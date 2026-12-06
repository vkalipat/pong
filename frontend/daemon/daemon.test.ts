import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { classifyToolAction } = require('./riskClassifier.cjs');
const { isUnsafeIcloudPath, parseCodexTomlMcps, sanitizeEndpoint } = require('./discovery.cjs');
const { createGitWorktree, getGitDiff, listWorkspaceFiles, removeGitWorktree } = require('./workspaceOps.cjs');
const { PongStateStore, verifyAuditTrail } = require('./stateStore.cjs');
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
  it('flags destructive commands, outside-workspace writes, and sensitive files with deterministic SHA-256', () => {
    const res1 = classifyToolAction({
      toolName: 'Bash',
      input: { command: 'rm -rf /tmp/foo && cat ~/.ssh/id_rsa' },
      cwd: '/tmp/workspace',
      summary: 'Cleanup',
    });
    expect(res1.risks.map((r: { kind: string }) => r.kind)).toContain('destructive-command');
    expect(res1.risks.map((r: { kind: string }) => r.kind)).toContain('sensitive-file');
    expect(res1.actionSha256).toMatch(/^[0-9a-f]{64}$/);

    const outside = classifyToolAction({
      toolName: 'Write',
      input: { file_path: '/etc/hosts' },
      cwd: '/tmp/workspace',
      summary: 'Edit hosts',
    });
    expect(outside.risks.map((r: { kind: string }) => r.kind)).toContain('outside-workspace');
    expect(outside.risks.map((r: { kind: string }) => r.kind)).toContain('sensitive-file');
  });
});

describe('discovery safety', () => {
  it('strips credentials from HTTP MCP endpoints and parses Codex TOML without leaking env', () => {
    expect(sanitizeEndpoint('https://user:secret@mcp.example.com/sse?api_key=tok123')).toBe(
      'https://mcp.example.com/sse',
    );
    const parsed = parseCodexTomlMcps(`
[mcp_servers.github]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github"]
env = { GITHUB_TOKEN = "ghp_super_secret" }

[mcp_servers.remote]
url = "https://tok:pw@api.example.com/mcp?secret=1"
enabled = false
`);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ name: 'github', transport: 'stdio', endpointOrCommand: 'npx -y @modelcontextprotocol/server-github', enabled: true });
    expect(JSON.stringify(parsed)).not.toContain('ghp_super_secret');
    expect(parsed[1]).toMatchObject({ name: 'remote', transport: 'http', endpointOrCommand: 'https://api.example.com/mcp', enabled: false });
  });

  it('blocks iCloud Documents and Desktop paths from discovery', () => {
    const home = '/Users/example';
    expect(isUnsafeIcloudPath('/Users/example/Documents/notes', home)).toBe(true);
    expect(isUnsafeIcloudPath('/Users/example/Desktop', home)).toBe(true);
    expect(isUnsafeIcloudPath('/Users/example/Projects/pong', home)).toBe(false);
  });
});

describe('workspaceOps', () => {
  it('reads real git diff, creates and removes an isolated worktree, and lists workspace files', () => {
    const repo = makeTempDir('pong-git-');
    const dataDir = makeTempDir('pong-data-');
    const git = (args: string[]) =>
      execFileSync('git', args, {
        cwd: repo,
        env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' },
        stdio: 'ignore',
      });
    git(['init', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'app.ts'), 'export const x = 1;\n');
    git(['add', 'app.ts']);
    git(['commit', '-m', 'init']);

    fs.writeFileSync(path.join(repo, 'app.ts'), 'export const x = 2;\nexport const y = 3;\n');
    fs.writeFileSync(path.join(repo, 'notes.txt'), 'hello pong\n');

    const diff = getGitDiff(repo);
    expect(diff.isGitRepo).toBe(true);
    expect(diff.branch).toBe('main');
    expect(diff.dirtyCount).toBe(2);
    expect(diff.files.some((f: { path: string }) => f.path === 'app.ts')).toBe(true);
    expect(diff.files.some((f: { path: string }) => f.path.includes('notes.txt'))).toBe(true);

    const files = listWorkspaceFiles(repo, 'app');
    expect(files.map((f: { path: string }) => f.path)).toEqual(['app.ts']);

    const wt = createGitWorktree(repo, 'pong/feature-test', dataDir);
    expect(fs.existsSync(wt.worktreePath)).toBe(true);
    expect(wt.branch).toBe('pong/feature-test');
    removeGitWorktree(wt.repoRoot, wt.worktreePath);
    expect(fs.existsSync(wt.worktreePath)).toBe(false);
  });
});

describe('stateStore and pongd server', () => {
  it('persists state atomically, verifies SHA-256 audit chain, and serves authenticated API', async () => {
    const dataDir = makeTempDir('pong-srv-data-');
    const projDir = makeTempDir('pong-srv-proj-');
    const store = new PongStateStore(dataDir);
    store.appendAudit({ sessionId: 's1', provider: 'claude', tool: 'Bash', decision: 'approved', summary: 'npm test', cwd: projDir });
    store.appendAudit({ sessionId: 's1', provider: 'claude', tool: 'Edit', decision: 'tool-ok', summary: 'Edit app.ts', cwd: projDir });
    expect(store.verifyAudit()).toEqual({ valid: true, checkedCount: 2 });

    const tampered = store.state.auditTrail.map((e: Record<string, unknown>, i: number) =>
      i === 0 ? { ...e, summary: 'tampered' } : e,
    );
    expect(verifyAuditTrail(tampered).valid).toBe(false);

    const daemon = await startPongDaemon({ dataDir, port: 0 });
    try {
      // Unauthenticated request rejected
      const unauth = await fetch(`${daemon.url}/api/bootstrap`);
      expect(unauth.status).toBe(401);

      // Evil origin rejected
      const evil = await fetch(`${daemon.url}/api/bootstrap`, {
        headers: { 'x-pong-token': daemon.token, origin: 'https://evil.example.com' },
      });
      expect(evil.status).toBe(403);

      // Authenticated bootstrap succeeds with zero fake demo sessions
      const boot = await fetch(`${daemon.url}/api/bootstrap`, {
        headers: { 'x-pong-token': daemon.token },
      });
      expect(boot.status).toBe(200);
      const bootJson = await boot.json();
      expect(bootJson.state.sessions).toEqual([]);
      expect(Array.isArray(bootJson.discovery.providers)).toBe(true);

      // Create a real session in projDir
      const created = await fetch(`${daemon.url}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pong-token': daemon.token },
        body: JSON.stringify({ cwd: projDir, name: 'Test Agent', provider: 'claude' }),
      });
      expect(created.status).toBe(201);
      const { session } = await created.json();
      expect(session.cwd).toBe(fs.realpathSync(projDir).replace(/^\/private/, '') === projDir ? projDir : path.resolve(projDir));
      expect(session.name).toBe('Test Agent');

      // Open and close an interactive PTY
      const termRes = await fetch(`${daemon.url}/api/terminal/open`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pong-token': daemon.token },
        body: JSON.stringify({ cwd: projDir, cols: 80, rows: 24 }),
      });
      expect(termRes.status).toBe(201);
      const term = await termRes.json();
      expect(term.id).toBeTruthy();

      const closeRes = await fetch(`${daemon.url}/api/terminal/${encodeURIComponent(term.id)}`, {
        method: 'DELETE',
        headers: { 'x-pong-token': daemon.token },
      });
      expect(closeRes.status).toBe(200);
    } finally {
      await daemon.close();
    }
  });
});
