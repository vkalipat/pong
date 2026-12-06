import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { classifyToolAction } = require('./riskClassifier.cjs');
const { isUnsafeIcloudPath, parseCodexTomlMcps, readGitBranchQuick, redactCommandString, sanitizeEndpoint } = require('./discovery.cjs');
const { createGitWorktree, getGitDiff, listWorkspaceFiles, parseUnifiedDiff, removeGitWorktree } = require('./workspaceOps.cjs');
const { makeProjectId, PongStateStore, verifyAuditTrail } = require('./stateStore.cjs');
const { AgentProcessManager } = require('./agentAdapters.cjs');
const {
  LocalAnalyticsService,
  buildRangeBundle,
  buildRangeSpec,
  parseGitLogStream,
  parsePorcelainStatus,
  pctDelta,
  resolveGitLayout,
} = require('./analytics.cjs');
const {
  parseListeningServers,
  parseLsofCwds,
  parsePsAgentProcesses,
  scanDeviceActivity,
} = require('./deviceScan.cjs');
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

describe('LocalAnalyticsService, /api/analytics, and Device Scan/Fold', () => {
  it('handles numstat parsing, porcelain edge cases, same-name repo isolation, tool dedupe, DST days, and exact deltas', () => {
    // Porcelain branch parsing edge cases
    expect(parsePorcelainStatus('## No commits yet on main...origin/main\n?? a.ts\n', 'fallback')).toEqual({
      branch: 'main',
      dirtyCount: 1,
    });
    expect(parsePorcelainStatus('## HEAD-fix...origin/HEAD-fix\n', 'fallback')).toEqual({
      branch: 'HEAD-fix',
      dirtyCount: 0,
    });
    expect(parsePorcelainStatus('## HEAD (no branch)\n M x.ts\n', 'fallback')).toEqual({
      branch: 'HEAD',
      dirtyCount: 1,
    });

    // Exact deltas with null on zero baseline
    expect(pctDelta(5, 0)).toBeNull();
    expect(pctDelta(0, 1)).toBe(-100);
    expect(pctDelta(12, 1)).toBe(1100);

    // DST week window (Nov 5 2026 crosses US fall-back DST) must yield 7 distinct weekday labels
    const dstNow = new Date(2026, 10, 5, 12, 0, 0).getTime();
    const dstWeek = buildRangeSpec('week', dstNow);
    expect(dstWeek.labels).toHaveLength(7);
    expect(new Set(dstWeek.labels).size).toBe(7);

    // Same-name repos stay separate via repoId, __proto__ does not pollute Object.prototype,
    // approved + tool-error counts as 1 failed tool call (0% ok), future commits excluded
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000) - 3600;
    const commitsA = parseGitLogStream(
      [
        `@@PONG_COMMIT@@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\x1f${nowSec}\x1fVedant\x1fAdd feature`,
        '120\t14\tsrc/app.ts',
        '-\t-\tassets/logo.png',
      ].join('\n'),
      'web',
      '/tmp/a/web',
      'repo-a',
    );
    const commitsB = parseGitLogStream(
      [
        `@@PONG_COMMIT@@bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\x1f${nowSec - 1800}\x1fVedant\x1fFix bug`,
        '10\t2\tindex.ts',
      ].join('\n'),
      'web',
      '/tmp/b/web',
      'repo-b',
    );
    const futureCommit = parseGitLogStream(
      `@@PONG_COMMIT@@cccccccccccccccccccccccccccccccccccccccc\x1f${Math.floor(nowMs / 1000) + 172_800}\x1fVedant\x1fFuture`,
      '__proto__',
      '/tmp/proto',
      '__proto__',
    );

    const bundle = buildRangeBundle(
      'week',
      [...commitsA, ...commitsB, ...futureCommit],
      [
        { timestamp: new Date(nowMs - 1000).toISOString(), decision: 'approved' },
        { timestamp: new Date(nowMs - 500).toISOString(), decision: 'tool-error' },
      ],
      [{ provider: 'codex', tokenUsage: { input: 1000, cached: 600, output: 250 }, costUsd: 0.04 }],
      nowMs,
    );
    expect(bundle.commitsTotal).toBe(2);
    expect(bundle.seriesMeta.map((m: { key: string }) => m.key)).toEqual(['repo-a', 'repo-b']);
    expect(bundle.lines['repo-a']).toEqual({ added: 120, removed: 14 });
    expect(bundle.lines['repo-b']).toEqual({ added: 10, removed: 2 });
    expect(bundle.toolCount).toBe(1);
    expect(bundle.toolSuccessRate).toBe(0);
    expect(bundle.auditSpark.reduce((a: number, b: number) => a + b, 0)).toBe(2);
    expect(bundle.totalTokens).toBe(1250);
    expect(bundle.totalCostUsd).toBeCloseTo(0.04, 5);
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'added')).toBe(false);
  });

  it('hardens git execution (no fsmonitor), blocks iCloud/home/external gitdir, dedupes symlinks/subdirs/worktrees, and enforces auth', async () => {
    const fakeHome = makeTempDir('pong-home-');
    const dataDir = makeTempDir('pong-an-data-');
    const docsRepo = path.join(fakeHome, 'Documents', 'secret-repo');
    const repoDir = path.join(fakeHome, 'Projects', 'demo-repo');
    const subDir = path.join(repoDir, 'frontend');
    const symlinkDir = path.join(fakeHome, 'Projects', 'demo-link');
    const extGitdirRepo = path.join(fakeHome, 'Projects', 'ext-ptr');
    const nonGitDir = path.join(fakeHome, 'Projects', 'plain-folder');
    fs.mkdirSync(docsRepo, { recursive: true });
    fs.mkdirSync(subDir, { recursive: true });
    fs.mkdirSync(extGitdirRepo, { recursive: true });
    fs.mkdirSync(nonGitDir, { recursive: true });
    fs.symlinkSync(repoDir, symlinkDir);

    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 't@example.com',
    };
    const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, env: gitEnv, stdio: 'pipe' });

    git(docsRepo, ['init', '-b', 'main']);
    fs.writeFileSync(path.join(extGitdirRepo, '.git'), `gitdir: ${path.join(docsRepo, '.git')}\n`);

    git(repoDir, ['init', '-b', 'main']);

    fs.writeFileSync(path.join(repoDir, 'package.json'), '{"name":"demo"}\n');
    fs.writeFileSync(path.join(repoDir, 'index.ts'), 'export const x = 1;\n');
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'First real commit']);
    fs.writeFileSync(path.join(repoDir, 'index.ts'), 'export const x = 2;\nexport const y = 3;\n');
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'Second real commit']);
    fs.writeFileSync(path.join(repoDir, 'dirty.txt'), 'uncommitted\n');

    // Linked git worktree sharing the same commonDir
    const wtDir = path.join(fakeHome, 'Projects', 'demo-wt');
    git(repoDir, ['worktree', 'add', '-b', 'feat-wt', wtDir]);

    // Plant an fsmonitor script AFTER fixture setup to prove LocalAnalyticsService never executes it
    const pwnMarker = path.join(dataDir, 'fsmonitor-ran');
    git(repoDir, ['config', 'core.fsmonitor', `touch ${pwnMarker}`]);
    expect(fs.existsSync(pwnMarker)).toBe(false);

    // iCloud, home ancestor, and external gitdir pointing into Documents must all be rejected
    expect(await resolveGitLayout(docsRepo, fakeHome)).toBeNull();
    expect(await resolveGitLayout(extGitdirRepo, fakeHome)).toBeNull();
    expect(await resolveGitLayout(fakeHome, fakeHome)).toBeNull();
    expect(await resolveGitLayout(nonGitDir, fakeHome)).toBeNull();
    expect(readGitBranchQuick(extGitdirRepo, fakeHome)).toBeNull();
    expect(readGitBranchQuick(docsRepo, fakeHome)).toBeNull();

    const svc = new LocalAnalyticsService({ homeDir: fakeHome });
    const direct = await svc.compute({
      state: {
        projects: [
          { id: 'p1', name: 'demo-repo', path: repoDir, isGitRepo: true },
          { id: 'p2', name: 'demo-link', path: symlinkDir, isGitRepo: true },
          { id: 'p3', name: 'docs-bad', path: docsRepo, isGitRepo: true },
          { id: 'p4', name: 'ext-bad', path: extGitdirRepo, isGitRepo: true },
        ],
        sessions: [
          { id: 's1', cwd: subDir, projectName: 'demo-repo', provider: 'claude' },
          { id: 's2', cwd: wtDir, worktreePath: wtDir, branch: 'feat-wt', projectName: 'demo-repo', provider: 'codex' },
          // A deleted worktree branch must never blank the repo's commit history
          { id: 's2b', cwd: wtDir, worktreePath: wtDir, branch: 'deleted-branch-xyz', projectName: 'demo-repo', provider: 'codex' },
          { id: 's3', cwd: nonGitDir, projectName: 'plain-folder', provider: 'claude' },
        ],
        auditTrail: [],
      },
      discovery: { discoveredProjects: [] },
      force: true,
    });

    expect(fs.existsSync(pwnMarker)).toBe(false);
    expect(direct.repos).toHaveLength(1);
    expect(direct.repos[0]).toMatchObject({
      name: 'demo-repo',
      branch: 'main',
      commitsWeek: 2,
      dirtyCount: 1,
      language: 'TypeScript',
      activeAgents: 3,
    });
    expect(direct.repos[0]?.recentCommits?.length).toBe(2);
    expect(direct.ranges.week.commitsTotal).toBe(2);

    // Hermetic daemon test (skipAutoDiscovery keeps test isolated from developer ~/Projects)
    const daemon = await startPongDaemon({ dataDir, homeDir: fakeHome, port: 0, skipLock: true, skipAutoDiscovery: true });
    try {
      // Auth & origin enforcement on /api/analytics and /api/device/*
      expect((await fetch(`${daemon.url}/api/analytics`)).status).toBe(401);
      expect((await fetch(`${daemon.url}/api/analytics?token=${daemon.token}`)).status).toBe(401);
      expect(
        (await fetch(`${daemon.url}/api/analytics`, { headers: { 'x-pong-token': daemon.token, origin: 'https://evil.test' } })).status,
      ).toBe(403);
      expect((await fetch(`${daemon.url}/api/device/scan`)).status).toBe(401);

      const addRes = await fetch(`${daemon.url}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pong-token': daemon.token },
        body: JSON.stringify({ path: repoDir, name: 'demo-repo' }),
      });
      expect(addRes.status).toBe(201);
      const { project } = await addRes.json();

      const res = await fetch(`${daemon.url}/api/analytics?refresh=true`, {
        headers: { 'x-pong-token': daemon.token },
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.repos).toHaveLength(1);
      expect(body.repos[0]).toMatchObject({ commitsWeek: 2, dirtyCount: 1 });

      // Deleting project removes it cleanly from discovery and subsequent analytics
      const delRes = await fetch(`${daemon.url}/api/projects/${encodeURIComponent(project.id)}`, {
        method: 'DELETE',
        headers: { 'x-pong-token': daemon.token },
      });
      expect(delRes.status).toBe(200);
      const afterDel = await (
        await fetch(`${daemon.url}/api/analytics?refresh=true`, { headers: { 'x-pong-token': daemon.token } })
      ).json();
      expect(afterDel.repos).toHaveLength(0);

      // Device fold: folds repo + session cleanly, blocks iCloud, folds agy+ask as plan, returns foldedProjectPaths,
      // guards live externalPid with 409, and deduplicates on repeat fold
      daemon.store.state.profile.defaultPermissionMode = 'ask';
      const fold1 = await (
        await fetch(`${daemon.url}/api/device/fold`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-pong-token': daemon.token },
          body: JSON.stringify({
            repoPaths: [repoDir, docsRepo],
            sessions: [
              { provider: 'claude', cwd: repoDir, cliSessionId: 'cli-abc-123', livePid: process.pid, title: 'Live Thread' },
              { provider: 'agy', cwd: subDir, repoRoot: repoDir, livePid: 77771, title: 'Subfolder Agy' },
              { provider: 'codex', cwd: docsRepo, cliSessionId: 'cli-bad-icloud', title: 'Blocked' },
            ],
          }),
        })
      ).json();
      expect(fold1).toMatchObject({ foldedRepos: 1, foldedSessions: 2 });
      expect(fold1.foldedProjectPaths).toHaveLength(1);

      const agySess = daemon.store.state.sessions.find((s: { provider: string }) => s.provider === 'agy');
      expect(agySess?.permissionMode).toBe('plan');

      const liveSess = daemon.store.state.sessions.find((s: { cliSessionId?: string }) => s.cliSessionId === 'cli-abc-123');
      const livePromptRes = await fetch(`${daemon.url}/api/sessions/${liveSess.id}/prompt`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pong-token': daemon.token },
        body: JSON.stringify({ text: 'should be blocked while live pid exists' }),
      });
      expect(livePromptRes.status).toBe(409);

      const fold2 = await (
        await fetch(`${daemon.url}/api/device/fold`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-pong-token': daemon.token },
          body: JSON.stringify({
            repoPaths: [repoDir],
            sessions: [
              { provider: 'claude', cwd: repoDir, cliSessionId: 'cli-abc-123', title: 'Live Thread' },
              { provider: 'agy', cwd: subDir, repoRoot: repoDir, livePid: 77771, title: 'Subfolder Agy' },
            ],
          }),
        })
      ).json();
      expect(fold2).toMatchObject({ foldedRepos: 0, foldedSessions: 0, skippedRepos: 1, skippedSessions: 2 });

      // Live scan matches subfolder folded agent cleanly and keeps 2 same-folder agents separate
      const scanRes = await scanDeviceActivity({
        state: daemon.store.state,
        discovery: { discoveredProjects: [], providers: [], discoveredMcpServers: [] },
        homeDir: fakeHome,
        mockScan: {
          psOut: [
            `  77771   1 /usr/local/bin/agy acp`,
            `  77772   1 /usr/local/bin/agy acp`,
            `  88800   1 node /usr/local/bin/codex`,
            `  88801 88800 /opt/homebrew/bin/codex app-server`,
          ].join('\n'),
          cwdOut: [
            `p77771\nn${subDir}`,
            `p77772\nn${subDir}`,
            `p88801\nn${repoDir}`,
          ].join('\n'),
          recentCli: [
            { provider: 'codex', cliSessionId: 'cdx-1', cwd: repoDir, projectName: 'demo-repo', title: 'Codex T1', preview: 'hi', updatedAt: new Date().toISOString() },
          ],
        },
      });
      // Wrapper PID 88800 collapsed into child 88801; both agy PIDs kept distinct; 77771 marked alreadyFolded
      expect(scanRes.runningAgents.map((a: { pid: number }) => a.pid).sort()).toEqual([77771, 77772, 88801]);
      expect(scanRes.runningAgents.find((a: { pid: number }) => a.pid === 77771)?.alreadyFolded).toBe(true);
      expect(scanRes.runningAgents.find((a: { pid: number }) => a.pid === 77772)?.alreadyFolded).toBe(false);
      expect(scanRes.runningAgents.find((a: { pid: number }) => a.pid === 88801)?.cliSessionId).toBe('cdx-1');
    } finally {
      await daemon.close();
    }
  }, 15_000);

  it('parses running agent processes, lsof CWDs, and local dev servers without leaking CLI args', () => {
    const psSample = [
      '  101     1 /bin/zsh -c source ~/.claude/shell-snapshots/snap.sh',
      '  202    99 /usr/local/bin/claude --resume sess-1 --prompt "super secret prompt"',
      '  203    99 /opt/homebrew/bin/codex app-server',
      '  204    99 /Users/me/.local/bin/agy --version',
      '  205    99 /Users/me/.local/bin/agy acp',
      '  206    99 node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js',
      '  207   202 /usr/local/bin/claude --child-of-excluded',
    ].join('\n');
    const procs = parsePsAgentProcesses(psSample, new Set([999]));
    // Wrapper parent 202 (claude) is collapsed into its same-provider child 207
    expect(procs).toEqual([
      { pid: 203, ppid: 99, provider: 'codex' },
      { pid: 205, ppid: 99, provider: 'agy' },
      { pid: 206, ppid: 99, provider: 'claude' },
      { pid: 207, ppid: 202, provider: 'claude' },
    ]);
    expect(JSON.stringify(procs)).not.toContain('super secret');

    const cwds = parseLsofCwds('p202\nfcwd\nn/Users/me/Projects/pong\np203\nfcwd\nn/Users/me/Projects/app\n');
    expect(cwds.get(202)).toBe('/Users/me/Projects/pong');
    expect(cwds.get(203)).toBe('/Users/me/Projects/app');

    const servers = parseListeningServers(
      [
        'p500',
        'cnode',
        'n127.0.0.1:5173',
        'p501',
        'cnode',
        'n127.0.0.1:9233',
        'p502',
        'cpython3',
        'n*:8000',
        'p503',
        'cControlCenter',
        'n*:7000',
      ].join('\n'),
      new Set([999]),
      5174,
    );
    expect(servers).toEqual([
      { pid: 500, command: 'node', port: 5173, url: 'http://127.0.0.1:5173' },
      { pid: 502, command: 'python3', port: 8000, url: 'http://127.0.0.1:8000' },
    ]);
  });
});
