// Interactive local PTY manager powered by pong_pty.node (macOS forkpty N-API addon),
// with a clean child_process fallback for non-macOS or unbuilt native environments.
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveUserPath } = require('./pathResolver.cjs');

function loadNativePty() {
  if (process.platform !== 'darwin') return null;
  const baseDir = path.resolve(__dirname, '..', 'electron', 'native');
  const unpackedDir = baseDir.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');
  for (const candidate of [path.join(unpackedDir, 'pong_pty.node'), path.join(baseDir, 'pong_pty.node')]) {
    try {
      const mod = require(candidate);
      if (mod && typeof mod.spawn === 'function') return mod;
    } catch {
      // Try next
    }
  }
  return null;
}

class PtyManager extends EventEmitter {
  constructor() {
    super();
    this.native = loadNativePty();
    /** @type {Map<string, { nativeId?: number, child?: import('node:child_process').ChildProcess, cwd: string }>} */
    this.terminals = new Map();
    this.nativeIdToKey = new Map();
    this.seq = 0;
  }

  hasNativePty() {
    return Boolean(this.native);
  }

  open({ cwd, cols = 100, rows = 28 }) {
    const targetCwd = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
    const shell = process.env.SHELL || '/bin/zsh';
    const id = `term-${++this.seq}-${Date.now().toString(36)}`;
    const userPath = resolveUserPath();

    if (this.native) {
      const handle = this.native.spawn(
        { shell, cwd: targetCwd, cols, rows, path: userPath },
        (nativeId, chunk) => {
          const termId = this.nativeIdToKey.get(nativeId);
          if (termId) this.emit('data', { terminalId: termId, data: chunk });
        },
        (nativeId, code) => {
          const termId = this.nativeIdToKey.get(nativeId);
          this.nativeIdToKey.delete(nativeId);
          if (termId) {
            this.terminals.delete(termId);
            this.emit('exit', { terminalId: termId, code });
          }
        },
      );
      this.nativeIdToKey.set(handle.id, id);
      this.terminals.set(id, { nativeId: handle.id, cwd: targetCwd });
      return { id, pid: handle.pid, cwd: targetCwd, interactive: true };
    }

    // Fallback non-PTY shell
    const child = spawn(shell, ['-i'], {
      cwd: targetCwd,
      env: { ...process.env, PATH: userPath, TERM: 'xterm-256color' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (d) => this.emit('data', { terminalId: id, data: d.toString('utf8') }));
    child.stderr.on('data', (d) => this.emit('data', { terminalId: id, data: d.toString('utf8') }));
    child.on('close', (code) => {
      this.terminals.delete(id);
      this.emit('exit', { terminalId: id, code: code ?? 0 });
    });
    this.terminals.set(id, { child, cwd: targetCwd });
    return { id, pid: child.pid, cwd: targetCwd, interactive: false };
  }

  write(id, data) {
    const t = this.terminals.get(id);
    if (!t || typeof data !== 'string') return false;
    if (t.nativeId !== undefined && this.native) {
      return Boolean(this.native.write(t.nativeId, data));
    }
    if (t.child?.stdin && !t.child.stdin.destroyed) {
      t.child.stdin.write(data);
      return true;
    }
    return false;
  }

  resize(id, cols, rows) {
    const t = this.terminals.get(id);
    if (!t) return false;
    if (t.nativeId !== undefined && this.native) {
      return Boolean(this.native.resize(t.nativeId, cols, rows));
    }
    return true;
  }

  close(id) {
    const t = this.terminals.get(id);
    if (!t) return false;
    this.terminals.delete(id);
    if (t.nativeId !== undefined && this.native) {
      this.nativeIdToKey.delete(t.nativeId);
      this.native.kill(t.nativeId);
      return true;
    }
    if (t.child) {
      try { t.child.kill('SIGTERM'); } catch {}
      return true;
    }
    return false;
  }

  closeAll() {
    for (const id of [...this.terminals.keys()]) this.close(id);
  }
}

module.exports = { PtyManager };
