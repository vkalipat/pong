// Interactive local PTY manager powered by pong_pty.node (macOS forkpty N-API addon),
// with a clean process-group-managed child_process fallback for non-macOS environments.
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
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

function killGroup(pid) {
  if (!pid || pid <= 0) return;
  try { process.kill(-pid, 'SIGTERM'); } catch {
    try { process.kill(pid, 'SIGTERM'); } catch {}
  }
  const t = setTimeout(() => {
    try { process.kill(-pid, 'SIGKILL'); } catch {
      try { process.kill(pid, 'SIGKILL'); } catch {}
    }
  }, 1000);
  t.unref?.();
}

class PtyManager extends EventEmitter {
  constructor() {
    super();
    this.native = loadNativePty();
    /** @type {Map<string, { nativeId?: number, child?: import('node:child_process').ChildProcess, cwd: string, ownerId?: string, decoder: StringDecoder, errDecoder?: StringDecoder, exited?: boolean }>} */
    this.terminals = new Map();
    this.nativeIdToKey = new Map();
    this.seq = 0;
  }

  hasNativePty() {
    return Boolean(this.native);
  }

  open({ cwd, cols = 100, rows = 28, ownerId }) {
    let targetCwd;
    if (typeof cwd === 'string' && cwd.trim()) {
      const resolved = path.resolve(cwd.trim());
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        throw new Error(`Terminal working directory does not exist: ${resolved}`);
      }
      targetCwd = resolved;
    } else {
      targetCwd = os.homedir();
    }

    const shell = process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/zsh';
    const id = `term-${++this.seq}-${Date.now().toString(36)}`;
    const userPath = resolveUserPath();
    const decoder = new StringDecoder('utf8');

    const emitExitOnce = (termId, code) => {
      const entry = this.terminals.get(termId);
      if (!entry || entry.exited) return;
      entry.exited = true;
      const tail = entry.decoder.end();
      if (tail) this.emit('data', { terminalId: termId, data: tail });
      if (entry.errDecoder) {
        const errTail = entry.errDecoder.end();
        if (errTail) this.emit('data', { terminalId: termId, data: errTail });
      }
      if (entry.nativeId !== undefined) this.nativeIdToKey.delete(entry.nativeId);
      this.terminals.delete(termId);
      this.emit('exit', { terminalId: termId, code });
    };

    if (this.native) {
      const handle = this.native.spawn(
        { shell, cwd: targetCwd, cols, rows, path: userPath },
        (nativeId, chunk) => {
          const termId = this.nativeIdToKey.get(nativeId);
          const entry = termId ? this.terminals.get(termId) : null;
          if (!entry || entry.exited) return;
          const text = Buffer.isBuffer(chunk) ? entry.decoder.write(chunk) : String(chunk);
          if (text) this.emit('data', { terminalId: termId, data: text });
        },
        (nativeId, code) => {
          const termId = this.nativeIdToKey.get(nativeId);
          this.nativeIdToKey.delete(nativeId);
          if (termId) emitExitOnce(termId, code);
        },
      );
      this.nativeIdToKey.set(handle.id, id);
      this.terminals.set(id, { nativeId: handle.id, cwd: targetCwd, ownerId, decoder, exited: false });
      return { id, pid: handle.pid, cwd: targetCwd, interactive: true };
    }

    // Fallback non-PTY shell with process-group management and stream error guards
    const errDecoder = new StringDecoder('utf8');
    const child = spawn(shell, ['-i'], {
      cwd: targetCwd,
      env: { ...process.env, PATH: userPath, TERM: 'xterm-256color' },
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.on('error', () => {
      // Ignore EPIPE when child exits mid-write
    });
    child.stdout.on('data', (d) => {
      const text = decoder.write(d);
      if (text) this.emit('data', { terminalId: id, data: text });
    });
    child.stderr.on('data', (d) => {
      const text = errDecoder.write(d);
      if (text) this.emit('data', { terminalId: id, data: text });
    });
    child.on('error', (err) => {
      this.emit('data', { terminalId: id, data: `\r\nFailed to start shell: ${err.message}\r\n` });
      emitExitOnce(id, 127);
    });
    child.on('close', (code) => {
      emitExitOnce(id, code ?? 0);
    });
    this.terminals.set(id, { child, cwd: targetCwd, ownerId, decoder, errDecoder, exited: false });
    return { id, pid: child.pid, cwd: targetCwd, interactive: false };
  }

  write(id, data) {
    const t = this.terminals.get(id);
    if (!t || t.exited || typeof data !== 'string') return false;
    if (t.nativeId !== undefined && this.native) {
      return Boolean(this.native.write(t.nativeId, data));
    }
    if (t.child?.stdin && !t.child.stdin.destroyed) {
      try {
        t.child.stdin.write(data);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  resize(id, cols, rows) {
    const t = this.terminals.get(id);
    if (!t || t.exited) return false;
    if (t.nativeId !== undefined && this.native) {
      return Boolean(this.native.resize(t.nativeId, cols, rows));
    }
    return true;
  }

  close(id) {
    const t = this.terminals.get(id);
    if (!t) return false;
    if (t.nativeId !== undefined && this.native) {
      // Keep nativeIdToKey mapped so the native exit callback delivers terminal_exit once.
      this.native.kill(t.nativeId);
      return true;
    }
    if (t.child) {
      killGroup(t.child.pid);
      return true;
    }
    return false;
  }

  closeByOwner(ownerId) {
    if (!ownerId) return;
    for (const [id, t] of [...this.terminals.entries()]) {
      if (t.ownerId === ownerId) this.close(id);
    }
  }

  closeAll() {
    for (const id of [...this.terminals.keys()]) this.close(id);
  }
}

module.exports = { PtyManager };
