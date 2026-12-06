import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { classifyToolAction } = require('./riskClassifier.cjs');
const { isUnsafeIcloudPath, parseCodexTomlMcps, redactCommandString, sanitizeEndpoint } = require('./discovery.cjs');
const { createGitWorktree, getGitDiff, listWorkspaceFiles, parseUnifiedDiff, removeGitWorktree } = require('./workspaceOps.cjs');
const { makeProjectId, PongStateStore, verifyAuditTrail } = require('./stateStore.cjs');
const { AgentProcessManager } = require('./agentAdapters.cjs');
const { LocalAnalyticsService, buildRangeBundle, parseGitLogStream } = require('./analytics.cjs');
const { startPongDaemon } = require('./server.cjs');

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('riskClassifier', () => {
  it('flags destructive commands, outside-workspace writes (absolute and relative), and sensitive files', () => {
    const res1 = classifyToolAction({
      toolName: 'Bash',
      input: { command: 'rm -rf /tmp/foo && cat ~/.ssh/id_rsa' },
      cwd: '/tmp/workspace',
      summary: 'Cleanup',
    });
    expect(res1.risks.map((r: { kind: string }) => r.kind)).toContain('destructive-command');
    expect(res1.risks.map((r: { kind: string }) => r.kind)).toContain('sensitive-file');
    expect(res1.actionSha256).toMatch(/^[0-9a-f]{64}$/);

    const outsideAbs = classifyToolAction({
      toolName: 'Write',
      input: { file_path: '/etc/hosts' },
      cwd: '/tmp/workspace',
      summary: 'Edit hosts',
    });
    expect(outsideAbs.risks.map((r: { kind: string }) => r.kind)).toContain('outside-workspace');
    expect(outsideAbs.risks.map((r: { kind: string }) => r.kind)).toContain('sensitive-file');

    const outsideRel = classifyToolAction({
      toolName: 'Write',
      input: { file_path: '../../outside.txt' },
      cwd: '/tmp/a/b/workspace',
      summary: 'Relative traversal',
    });
    expect(outsideRel.risks.map((r: { kind: string }) => r.kind)).toContain('outside-workspace');
  });
});

describe('discovery safety', () => {
  it('strips credentials from HTTP endpoints, stdio args, and multi-line Codex TOML without leaking secrets', () => {
    expect(sanitizeEndpoint('https://user:secret@mcp.example.com/sse?api_key=tok123#frag')).toBe(
      'https://mcp.example.com/sse',
    );
    expect(redactCommandString('npx server --api-key sk-secret1234567890 TOKEN=abc123 postgres://u:p@db.local/app')).toBe(
      'npx server --api-key [redacted] TOKEN=[redacted] postgres://db.local/app',
    );
    const parsed = parseCodexTomlMcps(`
[mcp_servers.github]
command = "npx"
args = [
  "-y",
  "@modelcontextprotocol/server-github",
  "--token",
  "ghp_supersecretvalue123"
]
env = { GITHUB_TOKEN = "ghp_super_secret" }

[mcp_servers.remote]
url = "https://tok:pw@api.example.com/mcp?secret=1#hash" # inline comment
enabled = false
`);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      name: 'github',
      transport: 'stdio',
      endpointOrCommand: 'npx -y @modelcontextprotocol/server-github --token [redacted]',
      enabled: true,
    });
    expect(JSON.stringify(parsed)).not.toContain('ghp_super_secret');
    expect(JSON.stringify(parsed)).not.toContain('ghp_supersecretvalue123');
    expect(parsed[1]).toMatchObject({ name: 'remote', transport: 'http', endpointOrCommand: 'https://api.example.com/mcp', enabled: false });
  });

  it('blocks iCloud Documents and Desktop paths including case variants and symlinks', () => {
    const fakeHome = makeTempDir('pong-home-');
    const docs = path.join(fakeHome, 'Documents');
    const linkToDocs = path.join(fakeHome, 'ProjectsLink');
    fs.mkdirSync(docs, { recursive: true });
    fs.symlinkSync(docs, linkToDocs);

    expect(isUnsafeIcloudPath(path.join(docs, 'notes'), fakeHome)).toBe(true);
    expect(isUnsafeIcloudPath(path.join(fakeHome, 'Desktop'), fakeHome)).toBe(true);
    expect(isUnsafeIcloudPath(linkToDocs, fakeHome)).toBe(true);
    expect(isUnsafeIcloudPath(path.join(fakeHome, 'Projects', 'pong'), fakeHome)).toBe(false);
  });
});

describe('workspaceOps', () => {
  it('reads real git diff, ignores untracked symlinks, parses --/++ hunk lines, and protects dirty/external worktrees', () => {
    const repo = makeTempDir('pong-git-');
    const dataDir = makeTempDir('pong-data-');
    const outsideFile = path.join(dataDir, 'outside-secret.txt');
    fs.writeFileSync(outsideFile, 'TOP_SECRET_VALUE');

    const git = (args: string[]) =>
      execFileSync('git', args, {
        cwd: repo,
        env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' },
        stdio: 'ignore',
      });
    git(['init', '-b', 'release/1.2']);
    fs.writeFileSync(path.join(repo, 'app.ts'), 'export const x = 1;\n');
    git(['add', 'app.ts']);
    git(['commit', '-m', 'init']);

    fs.writeFileSync(path.join(repo, 'app.ts'), 'export const x = 2;\nexport const y = 3;\n');
    fs.writeFileSync(path.join(repo, 'notes.txt'), 'hello pong\n');
    fs.symlinkSync(outsideFile, path.join(repo, 'evil-link.txt'));

    const diff = getGitDiff(repo);
    expect(diff.isGitRepo).toBe(true);
    expect(diff.branch).toBe('release/1.2');
    expect(diff.files.some((f: { path: string }) => f.path === 'app.ts')).toBe(true);
    expect(diff.files.some((f: { path: string }) => f.path.includes('notes.txt'))).toBe(true);
    // Symlink target outside workspace must NOT be read or leaked
    expect(JSON.stringify(diff)).not.toContain('TOP_SECRET_VALUE');

    // Hunk lines starting with -- or ++ must not be mistaken for file headers
    const parsedHunk = parseUnifiedDiff(
      'diff --git a/a.sql b/a.sql\n--- a/a.sql\n+++ b/a.sql\n@@ -1,2 +1,2 @@\n--- old sql comment\n+++ new marker\n',
    );
    expect(parsedHunk[0].deletions).toBe(1);
    expect(parsedHunk[0].additions).toBe(1);

    const files = listWorkspaceFiles(repo, 'app');
    expect(files.map((f: { path: string }) => f.path)).toEqual(['app.ts']);

    // Worktree safety: refuses deleting outside managed worktrees and refuses dirty worktree without force
    expect(() => removeGitWorktree(repo, repo, { dataDir, force: true })).toThrow(/outside Pong-managed/i);

    const wt = createGitWorktree(repo, 'pong/feature-test', dataDir);
    expect(fs.existsSync(wt.worktreePath)).toBe(true);
    fs.writeFileSync(path.join(wt.worktreePath, 'uncommitted.txt'), 'work in progress\n');
    expect(() => removeGitWorktree(wt.repoRoot, wt.worktreePath, { dataDir, force: false })).toThrow(/uncommitted/i);
    expect(fs.existsSync(wt.worktreePath)).toBe(true);

    removeGitWorktree(wt.repoRoot, wt.worktreePath, { dataDir, force: true });
    expect(fs.existsSync(wt.worktreePath)).toBe(false);
  });
});

describe('stateStore, adapters, and pongd server', () => {
  it('assigns unique project IDs to sibling directories, backs up corrupt state, and detects tampered audit notes', () => {
    const idA = makeProjectId('/Users/example/Projects/alpha');
    const idB = makeProjectId('/Users/example/Projects/beta');
    expect(idA).not.toBe(idB);

    const dataDir = makeTempDir('pong-corrupt-');
    fs.writeFileSync(path.join(dataDir, 'state.json'), '{not valid json', 'utf8');
    const store = new PongStateStore(dataDir);
    expect(store.corruptBackupPath).toBeTruthy();
    expect(fs.existsSync(store.corruptBackupPath)).toBe(true);

    store.appendAudit({ sessionId: 's1', provider: 'claude', tool: 'Bash', decision: 'approved', summary: 'npm test', cwd: dataDir, note: 'looks good' });
    expect(store.verifyAudit()).toEqual({ valid: true, checkedCount: 1 });
    const tamperedNote = store.state.auditTrail.map((e: Record<string, unknown>) => ({ ...e, note: 'changed' }));
    expect(verifyAuditTrail(tamperedNote).valid).toBe(false);
  });

  it('decodes Antigravity stream-json envelopes and passes prompt via --print=<prompt>', async () => {
    const binDir = makeTempDir('pong-fake-agy-');
    const fakeAgy = path.join(binDir, 'agy');
    fs.writeFileSync(
      fakeAgy,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
const printArg = args.find((a) => a.startsWith('--print='));
if (!printArg || args.includes('-p')) process.exit(2);
const prompt = printArg.slice('--print='.length);
console.log(JSON.stringify({ event: 'init', conversation_id: 'conv-agy-1', init: { model: 'gemini-4-neon' } }));
console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/tmp/a.ts' } } } }));
console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'read_file', duration_seconds: 0.12 } }));
console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'echo:' + prompt } }));
console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'conv-agy-1', status: 'SUCCESS', response: 'echo:' + prompt, usage: { input_tokens: 100, output_tokens: 12, thinking_tokens: 4, cache_read_tokens: 50 } } }));
`,
      { mode: 0o755 },
    );

    const mgr = new AgentProcessManager();
    const events: Array<{ type: string; [k: string]: unknown }> = [];
    const done = new Promise<void>((resolve) => {
      mgr.on('event', (ev: { type: string }) => {
        events.push(ev);
        if (ev.type === 'turn_done') resolve();
      });
    });

    mgr.startTurn({
      session: { id: 's-agy', provider: 'agy', cwd: binDir, permissionMode: 'plan', thinkingEffort: 'medium', model: 'gemini-4-neon' },
      prompt: '-v check prompt',
      providerPaths: { agy: fakeAgy },
    });
    await done;

    expect(events.some((e) => e.type === 'session_id' && e.cliSessionId === 'conv-agy-1')).toBe(true);
    expect(events.some((e) => e.type === 'tool_start' && e.toolName === 'read_file')).toBe(true);
    expect(events.some((e) => e.type === 'tool_end' && e.ok === true)).toBe(true);
    expect(events.filter((e) => e.type === 'delta').map((e) => e.text).join('')).toBe('echo:-v check prompt');
    expect(events.some((e) => e.type === 'usage')).toBe(true);
  });

  it('enforces header-only REST auth, input validation, approval expiry 409, and missing-CLI error rollback', async () => {
    const dataDir = makeTempDir('pong-srv-data-');
    const projDir = makeTempDir('pong-srv-proj-');
    const daemon = await startPongDaemon({ dataDir, port: 0 });
    try {
      // Unauthenticated request & query-string token on REST route are both rejected
      expect((await fetch(`${daemon.url}/api/bootstrap`)).status).toBe(401);
      expect((await fetch(`${daemon.url}/api/bootstrap?token=${daemon.token}`)).status).toBe(401);

      // Evil origin rejected
      const evil = await fetch(`${daemon.url}/api/bootstrap`, {
        headers: { 'x-pong-token': daemon.token, origin: 'https://evil.example.com' },
      });
      expect(evil.status).toBe(403);

      // Non-object JSON body rejected with 400
      const nullBody = await fetch(`${daemon.url}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pong-token': daemon.token },
        body: 'null',
      });
      expect(nullBody.status).toBe(400);

      // Antigravity rejects unsupported "ask" permission mode
      const badAgy = await fetch(`${daemon.url}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pong-token': daemon.token },
        body: JSON.stringify({ cwd: projDir, provider: 'agy', permissionMode: 'ask' }),
      });
      expect(badAgy.status).toBe(400);

      // Missing CLI binary rolls session status back to 'error' instead of leaving 'running'
      await fetch(`${daemon.url}/api/profile`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'x-pong-token': daemon.token },
        body: JSON.stringify({ providerPaths: { claude: '/nonexistent/claude-binary' } }),
      });
      const created = await fetch(`${daemon.url}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pong-token': daemon.token },
        body: JSON.stringify({ cwd: projDir, name: 'Test Agent', provider: 'claude' }),
      });
      expect(created.status).toBe(201);
      const { session } = await created.json();

      const promptRes = await fetch(`${daemon.url}/api/sessions/${session.id}/prompt`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pong-token': daemon.token },
        body: JSON.stringify({ text: 'hello' }),
      });
      expect(promptRes.status).toBe(400);

      const bootAfter = await (await fetch(`${daemon.url}/api/bootstrap`, { headers: { 'x-pong-token': daemon.token } })).json();
      expect(bootAfter.state.sessions[0].status).toBe('error');

      // Undelivered approval card gets 409 and is NEVER logged as "approved"
      daemon.store.state.approvals.push({
        id: 'apr-stale',
        sessionId: session.id,
        provider: 'claude',
        toolName: 'Bash',
        summary: 'ls',
        cwd: projDir,
        risks: [],
        actionSha256: '0'.repeat(64),
        createdAt: new Date().toISOString(),
        status: 'pending',
      });
      const staleRes = await fetch(`${daemon.url}/api/approvals/apr-stale/respond`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pong-token': daemon.token },
        body: JSON.stringify({ decision: 'allow' }),
      });
      expect(staleRes.status).toBe(409);
      const auditDecisions = daemon.store.state.auditTrail.map((e: { decision: string }) => e.decision);
      expect(auditDecisions).not.toContain('approved');
      expect(auditDecisions).toContain('expired');
    } finally {
      await daemon.close();
    }
  }, 15_000);
});

describe('LocalAnalyticsService & /api/analytics', () => {
  it('parses git numstat logs (including binary rows) and computes range bundles', () => {
    const nowSec = Math.floor(Date.now() / 1000) - 3600;
    const raw = [
      `@@PONG_COMMIT@@abcdef1234567890\x1f${nowSec}\x1fVedant\x1fAdd dither dashboard`,
      '120\t14\tsrc/OverviewBoard.tsx',
      '-\t-\tassets/logo.png',
      `@@PONG_COMMIT@@1234567abcdef999\x1f${nowSec - 7200}\x1fVedant\x1fInitial setup`,
      '40\t0\tREADME.md',
    ].join('\n');
    const commits = parseGitLogStream(raw, 'pong', '/tmp/pong');
    expect(commits).toHaveLength(2);
    expect(commits[0]).toMatchObject({ hash: 'abcdef1', additions: 120, deletions: 14, subject: 'Add dither dashboard' });
    expect(commits[1]).toMatchObject({ hash: '1234567', additions: 40, deletions: 0 });

    const bundle = buildRangeBundle(
      'week',
      commits,
      [
        { timestamp: new Date().toISOString(), decision: 'tool-ok' },
        { timestamp: new Date().toISOString(), decision: 'tool-error' },
      ],
      [{ tokenUsage: { input: 1000, cached: 500, output: 250 }, costUsd: 0.04 }],
      Date.now(),
    );
    expect(bundle.commitsTotal).toBe(2);
    expect(bundle.seriesMeta[0]).toMatchObject({ key: 'pong' });
    expect(bundle.lines.pong).toEqual({ added: 160, removed: 14 });
    expect(bundle.toolCount).toBe(2);
    expect(bundle.toolSuccessRate).toBe(50);
    expect(bundle.totalTokens).toBe(1750);
    expect(bundle.totalCostUsd).toBeCloseTo(0.04, 5);
  });

  it('collects real local git commit stats over GET /api/analytics without blocking', async () => {
    const dataDir = makeTempDir('pong-an-data-');
    const repoDir = makeTempDir('pong-an-repo-');
    const git = (args: string[]) =>
      execFileSync('git', args, {
        cwd: repoDir,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 't@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 't@example.com',
        },
        stdio: 'pipe',
      });
    git(['init', '-b', 'main']);
    fs.writeFileSync(path.join(repoDir, 'package.json'), '{"name":"demo"}\n');
    fs.writeFileSync(path.join(repoDir, 'index.ts'), 'export const x = 1;\n');
    git(['add', '.']);
    git(['commit', '-m', 'First real commit']);
    fs.writeFileSync(path.join(repoDir, 'index.ts'), 'export const x = 2;\nexport const y = 3;\n');
    git(['add', '.']);
    git(['commit', '-m', 'Second real commit']);
    fs.writeFileSync(path.join(repoDir, 'dirty.txt'), 'uncommitted\n');

    const svc = new LocalAnalyticsService();
    const direct = await svc.compute({
      state: {
        projects: [
          { id: 'p1', name: 'demo-repo', path: repoDir, isGitRepo: true },
          // Duplicate case-variant / symlink-like alias should deduplicate cleanly
          { id: 'p2', name: 'demo-repo', path: `${repoDir}/`, isGitRepo: true },
        ],
        sessions: [],
        auditTrail: [],
      },
      discovery: { discoveredProjects: [] },
      force: true,
    });
    expect(direct.repos).toHaveLength(1);
    expect(direct.repos[0]?.recentCommits?.length).toBe(2);
    expect(direct.repos[0]).toMatchObject({
      name: 'demo-repo',
      branch: 'main',
      commitsWeek: 2,
      dirtyCount: 1,
      language: 'TypeScript',
    });
    expect(direct.repos[0].dailyActivity).toHaveLength(14);
    expect(direct.repos[0].dailyActivity.reduce((a: number, b: number) => a + b, 0)).toBe(2);
    expect(direct.ranges.week.commitsTotal).toBe(2);
    expect(direct.recentCommits[0]?.subject).toBe('Second real commit');

    const daemon = await startPongDaemon({ dataDir, port: 0, skipLock: true });
    try {
      const addRes = await fetch(`${daemon.url}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pong-token': daemon.token },
        body: JSON.stringify({ path: repoDir, name: 'demo-repo' }),
      });
      expect(addRes.status).toBe(201);

      const res = await fetch(`${daemon.url}/api/analytics?refresh=true`, {
        headers: { 'x-pong-token': daemon.token },
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      const canonicalRepoDir = fs.realpathSync.native(repoDir);
      const found = body.repos.find((r: { path: string }) => r.path === canonicalRepoDir);
      expect(found).toBeDefined();
      expect(found.commitsWeek).toBe(2);
      expect(found.dirtyCount).toBe(1);
    } finally {
      await daemon.close();
    }
  }, 15_000);
});
