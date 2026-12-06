// Command-T workspace panes:
// 1. Real interactive macOS zsh PTY powered by @xterm/xterm + @xterm/addon-fit + pong_pty.node
// 2. Real git status & unified diff pane for the active agent's cwd
// 3. Real local dev-server URL preview pane
import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { usePong } from '../../lib/pongController';
import type { GitDiffResult } from '../../types/pong';
import '../../styles/extensions.css';

export type WorkspaceTabKind = 'agent' | 'terminal' | 'diff' | 'browser';

export interface WorkspaceTab {
  readonly id: string;
  readonly kind: WorkspaceTabKind;
  readonly title: string;
  readonly cwd?: string;
}

export const DEFAULT_AGENT_TAB: WorkspaceTab = {
  id: 'tab-agent',
  kind: 'agent',
  title: 'Chat',
};

export function TabKindIcon({ kind }: { kind: WorkspaceTabKind }) {
  if (kind === 'terminal') {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="4 17 10 11 4 5" />
        <line x1="12" y1="19" x2="20" y2="19" />
      </svg>
    );
  }
  if (kind === 'diff') {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <line x1="9" y1="15" x2="15" y2="15" />
      </svg>
    );
  }
  if (kind === 'browser') {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <line x1="2" y1="12" x2="22" y2="12" />
        <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
      </svg>
    );
  }
  return null;
}

const LAUNCH_OPTIONS: readonly { readonly kind: Exclude<WorkspaceTabKind, 'agent'>; readonly title: string; readonly keyHint: string }[] = [
  { kind: 'terminal', title: 'Terminal', keyHint: 'T' },
  { kind: 'diff', title: 'Git Diff', keyHint: 'D' },
  { kind: 'browser', title: 'Preview', keyHint: 'B' },
];

export interface CommandTModalProps {
  readonly onSelect: (kind: Exclude<WorkspaceTabKind, 'agent'>, title: string) => void;
  readonly onClose: () => void;
}

export function CommandTModal({ onSelect, onClose }: CommandTModalProps) {
  const [index, setIndex] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        setIndex((i) => (i + 1) % LAUNCH_OPTIONS.length);
        return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        setIndex((i) => (i - 1 + LAUNCH_OPTIONS.length) % LAUNCH_OPTIONS.length);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const pick = LAUNCH_OPTIONS[index];
        if (pick) onSelect(pick.kind, pick.title);
        return;
      }
      const byKey = LAUNCH_OPTIONS.find((o) => o.keyHint.toLowerCase() === e.key.toLowerCase());
      if (byKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        onSelect(byKey.kind, byKey.title);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, onSelect, onClose]);

  return (
    <div className="cmdt-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panelRef} className="cmdt-panel" role="dialog" aria-modal="true" aria-label="New workspace tab" tabIndex={-1}>
        <div className="cmdt-head">
          <span className="cmdt-title">New tab</span>
          <span className="cmdt-hint">⌘T</span>
        </div>
        <div className="cmdt-grid">
          {LAUNCH_OPTIONS.map((opt, i) => (
            <button
              key={opt.kind}
              type="button"
              className={`cmdt-item${i === index ? ' active' : ''}`}
              onMouseEnter={() => setIndex(i)}
              onClick={() => onSelect(opt.kind, opt.title)}
            >
              <span className="cmdt-item-icon"><TabKindIcon kind={opt.kind} /></span>
              <span className="cmdt-item-label">{opt.title}</span>
              <span className="cmdt-item-key">{opt.keyHint}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Real interactive macOS zsh PTY pane rendered with xterm.js, anchored to its launch directory. */
export function InteractiveTerminalPane({ initialCwd }: { readonly initialCwd?: string }) {
  const { controller, vm } = usePong();
  const launchCwd = useRef(initialCwd || vm.activeSession?.cwd || vm.discovery.homeDir || '');
  const hostRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'connecting' | 'live' | 'exited' | 'error'>('connecting');
  const [actualCwd, setActualCwd] = useState<string>(launchCwd.current);
  const [isInteractivePty, setIsInteractivePty] = useState(true);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    const client = controller.getClient();
    const container = hostRef.current;
    if (!client || !container) {
      setStatus('error');
      setErrMsg('Local Pong daemon is not connected.');
      return;
    }

    const term = new Terminal({
      cursorBlink: true,
      fontFamily: "'SF Mono', ui-monospace, Menlo, Monaco, monospace",
      fontSize: 12.5,
      lineHeight: 1.38,
      theme: {
        background: '#090d14',
        foreground: '#f4f4f5',
        cursor: '#2dd4bf',
        selectionBackground: 'rgba(45, 212, 191, 0.28)',
        black: '#090d14',
        red: '#fb7185',
        green: '#4ade80',
        yellow: '#fbbf24',
        blue: '#38bdf8',
        magenta: '#c084fc',
        cyan: '#2dd4bf',
        white: '#f4f4f5',
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(container);
    fitAddon.fit();

    let termId: string | null = null;
    let alive = true;
    // Buffer early terminal_data/exit events by id until openTerminal resolves
    const earlyData = new Map<string, string[]>();
    const earlyExit = new Map<string, number>();
    // Serialize writes in FIFO order so rapid typing never reorders across HTTP POSTs
    let writeQueue: Promise<unknown> = Promise.resolve();

    const handleExit = (code: number) => {
      setStatus('exited');
      term.writeln(`\r\n\x1b[90m[Process exited with code ${code}]\x1b[0m`);
    };

    const unsub = controller.subscribeTerminal((ev) => {
      if (!alive) return;
      if (!termId) {
        if (ev.type === 'data') {
          const list = earlyData.get(ev.terminalId) ?? [];
          list.push(ev.data);
          earlyData.set(ev.terminalId, list);
        } else if (ev.type === 'exit') {
          earlyExit.set(ev.terminalId, ev.code);
        }
        return;
      }
      if (ev.terminalId !== termId) return;
      if (ev.type === 'data') term.write(ev.data);
      else if (ev.type === 'exit') handleExit(ev.code);
    });

    const onData = term.onData((data) => {
      if (!termId) return;
      const targetId = termId;
      writeQueue = writeQueue.then(() => client.writeTerminal(targetId, data)).catch(() => {});
    });

    const ro = new ResizeObserver(() => {
      fitAddon.fit();
      if (termId) void client.resizeTerminal(termId, term.cols, term.rows).catch(() => {});
    });
    ro.observe(container);

    void client
      .openTerminal(launchCwd.current, term.cols, term.rows)
      .then((opened) => {
        if (!alive) {
          void client.closeTerminal(opened.id).catch(() => {});
          return;
        }
        termId = opened.id;
        setActualCwd(opened.cwd);
        setIsInteractivePty(opened.interactive);
        setStatus('live');
        const buffered = earlyData.get(opened.id);
        if (buffered) {
          for (const chunk of buffered) term.write(chunk);
        }
        if (earlyExit.has(opened.id)) {
          handleExit(earlyExit.get(opened.id)!);
        }
        earlyData.clear();
        earlyExit.clear();
        term.focus();
      })
      .catch((err) => {
        if (!alive) return;
        setStatus('error');
        setErrMsg(err instanceof Error ? err.message : 'Failed to open terminal.');
      });

    return () => {
      alive = false;
      unsub();
      onData.dispose();
      ro.disconnect();
      if (termId) void client.closeTerminal(termId).catch(() => {});
      term.dispose();
    };
  }, [controller]);

  return (
    <section className="pane-surface pane-terminal-pty" aria-label="Interactive workspace terminal">
      <div className="pane-bar">
        <span className="mono muted">{actualCwd || 'Local shell'}</span>
        <span className={`set-status-dot ${status === 'live' ? 'ok' : status === 'error' ? 'err' : 'warn'}`}>
          {status === 'live'
            ? (isInteractivePty ? 'zsh · PTY' : 'zsh · Pipe')
            : status === 'connecting'
              ? 'Starting…'
              : status === 'exited'
                ? 'Exited'
                : 'Error'}
        </span>
      </div>
      {errMsg ? <div className="empty-note" style={{ padding: 20 }}>{errMsg}</div> : <div ref={hostRef} className="xterm-host" />}
    </section>
  );
}

/** Real git status and unified diff pane for the active agent's working directory. */
export function GitDiffPane() {
  const { controller, vm } = usePong();
  const sessionId = vm.activeSession?.id ?? null;
  const diffEpoch = sessionId ? (vm.diffEpochBySession[sessionId] ?? 0) : 0;
  const [diff, setDiff] = useState<GitDiffResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  const loadDiff = useCallback(async () => {
    const client = controller.getClient();
    if (!client || !sessionId) {
      setDiff(null);
      setError(null);
      return;
    }
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await client.getDiff(sessionId);
      if (seq !== reqSeqRef.current) return;
      setDiff(res);
      setSelectedPath((prev) => (prev && res.files.some((f) => f.path === prev) ? prev : (res.files[0]?.path ?? null)));
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setDiff(null);
      setError(err instanceof Error ? err.message : 'Failed to read git diff.');
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [controller, sessionId]);

  useEffect(() => {
    void loadDiff();
  }, [loadDiff, diffEpoch]);

  const activeFile = diff?.files.find((f) => f.path === selectedPath) ?? diff?.files[0];

  return (
    <section className="pane-surface pane-diff" aria-label="Git diff">
      <div className="pane-bar">
        <span className="mono">
          {error
            ? 'Diff unavailable'
            : diff?.isGitRepo
              ? `${diff.branch || 'HEAD'} · ${diff.dirtyCount} changed`
              : diff
                ? 'Not a git repository'
                : 'Git Diff'}
        </span>
        <button className="compact-btn" type="button" disabled={loading || !sessionId} onClick={() => void loadDiff()}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {error ? (
        <div className="empty-note" style={{ padding: '24px 20px' }}>{error}</div>
      ) : diff && diff.files.length > 0 ? (
        <>
          <div className="diff-files" role="tablist" aria-label="Modified files">
            {diff.files.map((f) => (
              <button
                key={f.path}
                type="button"
                role="tab"
                aria-selected={activeFile?.path === f.path}
                className={`diff-file-btn${activeFile?.path === f.path ? ' active' : ''}`}
                onClick={() => setSelectedPath(f.path)}
              >
                <span className="mono">{f.path}</span>
                <span className="diff-stat">
                  <span className="diff-add">+{f.additions}</span>
                  <span className="diff-del">-{f.deletions}</span>
                </span>
              </button>
            ))}
          </div>
          {activeFile && (
            <div className="diff-code">
              {activeFile.lines.map((line, i) => (
                <div key={i} className={`diff-row ${line.type}`}>
                  <span className="diff-ln">{line.ln || ''}</span>
                  <span className="diff-sign">{line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}</span>
                  <span>{line.text}</span>
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <div className="empty-note" style={{ padding: '24px 20px' }}>
          {loading
            ? 'Reading git diff…'
            : !diff
              ? 'Select an agent to inspect its working tree.'
              : !diff.isGitRepo
                ? 'This directory is not a git repository.'
                : diff.dirtyCount > 0
                  ? `${diff.dirtyCount} changed ${diff.dirtyCount === 1 ? 'file' : 'files'} (binary or non-text preview unavailable).`
                  : 'Working tree is clean.'}
        </div>
      )}
    </section>
  );
}

const LOOPBACK_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])$/i;

/** Real local dev-server preview pane (restricted to loopback hosts and blocking Pong/daemon origins). */
export function LocalPreviewPane() {
  const { controller } = usePong();
  const [urlInput, setUrlInput] = useState('http://127.0.0.1:3000');
  const [activeUrl, setActiveUrl] = useState('http://127.0.0.1:3000');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const navigate = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = urlInput.trim();
    if (!raw) return;
    const normalized = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
    try {
      const parsed = new URL(normalized);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setUrlError('Only http:// or https:// loopback preview URLs are supported.');
        return;
      }
      if (!LOOPBACK_HOST_RE.test(parsed.hostname)) {
        setUrlError('Preview is restricted to local loopback dev servers (127.0.0.1 or localhost).');
        return;
      }
      const selfOrigin = typeof window !== 'undefined' ? window.location.origin : '';
      const daemonOrigin = controller.getClient()?.getOrigin() ?? '';
      if (parsed.origin === selfOrigin || (daemonOrigin && parsed.origin === daemonOrigin)) {
        setUrlError('Cannot preview Pong’s own UI or local daemon origin inside the preview frame.');
        return;
      }
      setUrlError(null);
      setUrlInput(parsed.toString());
      setActiveUrl(parsed.toString());
      setNonce((n) => n + 1);
    } catch {
      setUrlError('Enter a valid local URL (for example http://127.0.0.1:3000).');
    }
  };

  return (
    <section className="pane-surface pane-browser" aria-label="Local web preview">
      <form className="browser-bar" onSubmit={navigate}>
        <input
          className="browser-url"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          aria-label="Preview URL"
          placeholder="http://127.0.0.1:3000"
        />
        <button className="compact-btn" type="submit">Go</button>
        <button className="compact-btn" type="button" onClick={() => setNonce((n) => n + 1)}>Reload</button>
      </form>
      {urlError ? (
        <div className="empty-note" style={{ padding: '24px 20px' }}>{urlError}</div>
      ) : (
        <iframe
          key={`${activeUrl}-${nonce}`}
          className="browser-frame"
          src={activeUrl}
          title="Local preview"
          sandbox="allow-scripts allow-forms"
        />
      )}
    </section>
  );
}
