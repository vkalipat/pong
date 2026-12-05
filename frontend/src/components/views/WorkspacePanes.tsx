// Command-T workspace panes for Pong: GateTerminalPane, PolicyDiffPane, and SignOnPreviewPane.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useCockpit } from '../../lib/cockpitController';
import { sessionDisplayTitle } from '../../lib/agentAvatars';
import { buildDynamicPolicyDiff, getEffortProfile, getModelProfile } from '../../lib/runtimeEngine';
import type { StepUpCard } from '../../types/cockpit';

export type WorkspaceTabKind = 'agent' | 'terminal' | 'diff' | 'browser';

export interface WorkspaceTab {
  readonly id: string;
  readonly kind: WorkspaceTabKind;
  readonly label: string;
}

const PICKER_ITEMS: readonly { readonly kind: WorkspaceTabKind; readonly label: string; readonly keyHint: string }[] = [
  { kind: 'agent', label: 'Chat', keyHint: '1' },
  { kind: 'terminal', label: 'Terminal', keyHint: '2' },
  { kind: 'diff', label: 'Policy Diff', keyHint: '3' },
  { kind: 'browser', label: 'Sign-On Preview', keyHint: '4' },
];

export interface WorkspaceCommandLauncherProps {
  readonly onPick: (kind: WorkspaceTabKind) => void;
  readonly onClose: () => void;
}

/** Command-T launcher for Chat, Terminal, Policy Diff, and Sign-On Preview panes. */
export function WorkspaceCommandLauncher({ onPick, onClose }: WorkspaceCommandLauncherProps) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Restore focus to the triggering element when the launcher closes.
  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    itemRefs.current[0]?.focus();
    return () => {
      prev?.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        setSelectedIdx((i) => {
          const next = e.shiftKey
            ? (i - 1 + PICKER_ITEMS.length) % PICKER_ITEMS.length
            : (i + 1) % PICKER_ITEMS.length;
          itemRefs.current[next]?.focus();
          return next;
        });
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        e.preventDefault();
        setSelectedIdx((i) => {
          const next = (i + 1) % PICKER_ITEMS.length;
          itemRefs.current[next]?.focus();
          return next;
        });
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        e.preventDefault();
        setSelectedIdx((i) => {
          const next = (i - 1 + PICKER_ITEMS.length) % PICKER_ITEMS.length;
          itemRefs.current[next]?.focus();
          return next;
        });
        return;
      }
      const num = Number(e.key);
      if (num >= 1 && num <= PICKER_ITEMS.length) {
        e.preventDefault();
        onPick(PICKER_ITEMS[num - 1]!.kind);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onPick, onClose]);

  return (
    <div
      className="cmdt-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="cmdt-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Open workspace pane"
      >
        <div className="cmdt-head">
          <span className="cmdt-title">Open pane</span>
          <span className="cmdt-hint">⌘T</span>
        </div>
        <div className="cmdt-grid">
          {PICKER_ITEMS.map((item, idx) => (
            <button
              key={item.kind}
              ref={(el) => {
                itemRefs.current[idx] = el;
              }}
              type="button"
              className={idx === selectedIdx ? 'cmdt-item active' : 'cmdt-item'}
              onFocus={() => setSelectedIdx(idx)}
              onMouseEnter={() => setSelectedIdx(idx)}
              onClick={() => onPick(item.kind)}
            >
              <span className="cmdt-item-icon" aria-hidden="true">
                <TabKindIcon kind={item.kind} />
              </span>
              <span className="cmdt-item-label">{item.label}</span>
              <span className="cmdt-item-key">{item.keyHint}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function TabKindIcon({ kind }: { kind: WorkspaceTabKind }) {
  if (kind === 'terminal') {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="4 17 10 11 4 5" />
        <line x1="12" y1="19" x2="20" y2="19" />
      </svg>
    );
  }
  if (kind === 'diff') {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3v14" />
        <path d="M5 10h14" />
        <path d="M5 21h14" />
      </svg>
    );
  }
  if (kind === 'browser') {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="9" />
        <path d="M3.6 9h16.8M3.6 15h16.8" />
        <path d="M12 3a14 14 0 0 0 0 18 14 14 0 0 0 0-18Z" />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Gate Terminal pane
// ---------------------------------------------------------------------------

interface TermLine {
  readonly id: string;
  readonly kind: 'cmd' | 'out' | 'ok' | 'warn';
  readonly text: string;
}

export function GateTerminalPane() {
  const { controller, vm } = useCockpit();
  const session = vm.activeSession;
  const title = session ? sessionDisplayTitle(session, vm.activeBackground) : 'pong';
  const env = session?.environment ?? 'bank-demo';
  const terminalEnabled = session ? session.allowedTools.includes('terminal') : true;

  const [lines, setLines] = useState<TermLine[]>(() => [
    { id: 't-1', kind: 'out', text: `connected  ${title.toLowerCase().replace(/\s+/g, '-')} (${env})` },
    { id: 't-2', kind: 'out', text: 'type help for available commands' },
  ]);
  const [input, setInput] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [lines]);

  if (session && !terminalEnabled) {
    return (
      <section className="pane-surface pane-terminal" aria-label="Gate terminal">
        <div className="pane-disabled-note">
          <div className="pane-disabled-title">Terminal disabled for {title}</div>
          <p className="pane-disabled-copy">
            Enable the Terminal tool to run workspace inspection commands in {env}.
          </p>
          <button
            className="btn-primary"
            type="button"
            onClick={() => controller.toggleSessionTool(session.id, 'terminal')}
          >
            Enable Terminal
          </button>
        </div>
      </section>
    );
  }

  const runCommand = (raw: string) => {
    const cmd = raw.trim();
    if (!cmd) return;
    setHistory((h) => [cmd, ...h.slice(0, 30)]);
    setHistIdx(-1);
    const id = `cmd-${Date.now()}-${Math.random()}`;
    const lower = cmd.toLowerCase();

    if (lower === 'clear') {
      setLines([]);
      return;
    }

    const out: TermLine[] = [{ id, kind: 'cmd', text: `${env} $ ${cmd}` }];
    if (lower === 'help') {
      out.push({ id: `${id}-1`, kind: 'out', text: 'status   plan   tools   model   effort   context   trail   ls   clear' });
    } else if (lower === 'status') {
      out.push({
        id: `${id}-1`,
        kind: 'ok',
        text: `session=${title}  model=${session?.model ?? 'claude-opus-5-5'}  effort=${session?.thinkingEffort ?? 'medium'}  state=${session?.status ?? 'idle'}  pending=${vm.pendingCount}`,
      });
    } else if (lower === 'model') {
      const mp = getModelProfile(session?.model ?? vm.state.orgConfig.defaultModel);
      out.push({
        id: `${id}-1`,
        kind: 'ok',
        text: `model=${mp.id}  soft_window=${Math.round(mp.softWindowTokens / 1000)}K  peak=${mp.checkThroughputPeak}/s  step_delay=${mp.stepDelayMs}ms`,
      });
    } else if (lower === 'effort') {
      const mp = getModelProfile(session?.model ?? vm.state.orgConfig.defaultModel);
      const ep = getEffortProfile(session?.thinkingEffort ?? 'medium');
      const reserve = Math.round((ep.baseThinkingTokens * mp.thinkingBudgetMultiplier) / 100) / 10;
      out.push({
        id: `${id}-1`,
        kind: 'ok',
        text: `effort=${ep.id}  reserve=${reserve}K  depth_scale=${ep.checkDepthScale}x  deep_verify=${ep.deepVerification}`,
      });
    } else if (lower === 'context') {
      const total = vm.telemetry.contextSlices.reduce((sum, s) => sum + s.tokens, 0);
      out.push({
        id: `${id}-0`,
        kind: 'ok',
        text: `context=${(total / 1000).toFixed(1)}K / ${Math.round(vm.telemetry.softWindow / 1000)}K (${vm.telemetry.compacted ? 'compacted' : 'active'})`,
      });
      vm.telemetry.contextSlices.forEach((s, i) => {
        out.push({
          id: `${id}-s${i}`,
          kind: 'out',
          text: `  ${s.label.padEnd(18)} ${(s.tokens / 1000).toFixed(1)}K  ${s.detail}`,
        });
      });
    } else if (lower === 'plan') {
      const pendingStepUps = vm.state.cards.filter(
        (c): c is StepUpCard => c.kind === 'step-up' && c.status === 'pending',
      );
      const step = pendingStepUps.find((c) => c.sessionId === session?.id);
      if (step) {
        step.changes.forEach((c, i) => {
          out.push({
            id: `${id}-c${i}`,
            kind: c.dangerFlag ? 'warn' : 'out',
            text: `${c.dangerFlag ? '!' : '+'} ${c.resource}  ${c.summary}`,
          });
        });
      } else {
        out.push({ id: `${id}-1`, kind: 'out', text: 'no pending plan changes' });
      }
    } else if (lower === 'tools') {
      const enabled = session?.allowedTools.length ? session.allowedTools.join('  ') : 'none';
      out.push({ id: `${id}-1`, kind: 'out', text: `tools: ${enabled}` });
    } else if (lower === 'trail') {
      const v = vm.telemetry.trailVerification;
      out.push({
        id: `${id}-1`,
        kind: v.valid ? 'ok' : 'warn',
        text: v.valid ? `sha256 chain verified (${v.checkedCount} entries)` : `chain mismatch at #${v.brokenAtSeq ?? '?'}`,
      });
    } else if (lower === 'ls') {
      const files = buildDynamicPolicyDiff(session, vm.state.cards).map((f) => f.path).join('   ');
      out.push({ id: `${id}-1`, kind: 'out', text: files });
    } else {
      out.push({ id: `${id}-1`, kind: 'warn', text: `unknown command: ${cmd} (try help)` });
    }
    setLines((prev) => [...prev, ...out]);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    runCommand(input);
    setInput('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp' && history.length > 0) {
      e.preventDefault();
      const next = Math.min(history.length - 1, histIdx + 1);
      setHistIdx(next);
      setInput(history[next] ?? '');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (histIdx <= 0) {
        setHistIdx(-1);
        setInput('');
      } else {
        const next = histIdx - 1;
        setHistIdx(next);
        setInput(history[next] ?? '');
      }
    }
  };

  return (
    <section className="pane-surface pane-terminal" aria-label="Gate terminal">
      <div className="term-output">
        {lines.map((l) => (
          <div key={l.id} className={`term-line ${l.kind}`}>
            {l.text}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <form className="term-input-row" onSubmit={onSubmit}>
        <span className="term-prompt">{env} $</span>
        <input
          className="term-input"
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Run command..."
          aria-label="Terminal command"
          autoFocus
        />
      </form>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Policy Diff pane (dynamically built from active session & step-up cards)
// ---------------------------------------------------------------------------

export function PolicyDiffPane() {
  const { vm } = useCockpit();
  const files = buildDynamicPolicyDiff(vm.activeSession, vm.state.cards);
  const [fileIdx, setFileIdx] = useState(0);
  const clampedIdx = Math.min(fileIdx, Math.max(0, files.length - 1));
  const active = files[clampedIdx] ?? files[0]!;

  return (
    <section className="pane-surface pane-diff" aria-label="PingOne policy diff">
      <div className="diff-files">
        {files.map((f, i) => (
          <button
            key={f.path}
            type="button"
            className={i === clampedIdx ? 'diff-file-btn active' : 'diff-file-btn'}
            onClick={() => setFileIdx(i)}
          >
            <span className="mono">{f.path}</span>
            <span className="diff-stat">
              <span className="diff-add">+{f.adds}</span>
              <span className="diff-del">-{f.dels}</span>
            </span>
          </button>
        ))}
      </div>
      <div className="diff-code" role="region" aria-label={active.path}>
        {active.hunks.map((line, i) => (
          <div key={`${active.path}-${i}`} className={`diff-row ${line.kind}`}>
            <span className="diff-ln">{line.num}</span>
            <span className="diff-sign">{line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}</span>
            <span className="diff-text">{line.text}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Sign-On Preview pane
// ---------------------------------------------------------------------------

export function SignOnPreviewPane() {
  const { controller, vm } = useCockpit();
  const session = vm.activeSession;
  const title = session ? sessionDisplayTitle(session, vm.activeBackground) : 'pong';
  const browserEnabled = session ? session.allowedTools.includes('browser') : true;
  const sessionId = session?.id ?? 'default';
  const env = session?.environment ?? 'bank-demo';
  const expectedOrigin = `https://${env}.pingone.app`;
  const defaultUrl = `${expectedOrigin}/signon`;

  const [urlsBySession, setUrlsBySession] = useState<Record<string, string>>({});
  const activeUrl = urlsBySession[sessionId] ?? defaultUrl;
  const [urlInput, setUrlInput] = useState(activeUrl);

  useEffect(() => {
    setUrlInput(urlsBySession[sessionId] ?? defaultUrl);
  }, [sessionId, defaultUrl, urlsBySession]);

  if (session && !browserEnabled) {
    return (
      <section className="pane-surface pane-browser" aria-label="PingOne sign-on preview">
        <div className="pane-disabled-note">
          <div className="pane-disabled-title">Browser preview disabled for {title}</div>
          <p className="pane-disabled-copy">
            Enable the Browser tool to preview PingOne sign-on flows for {env}.
          </p>
          <button
            className="btn-primary"
            type="button"
            onClick={() => controller.toggleSessionTool(session.id, 'browser')}
          >
            Enable Browser
          </button>
        </div>
      </section>
    );
  }

  const latestStepUp = session
    ? vm.state.cards.find((c): c is StepUpCard => c.kind === 'step-up' && c.sessionId === session.id)
    : undefined;
  const mfaBadge = !latestStepUp
    ? { text: 'MFA enforced', tone: 'ok' }
    : latestStepUp.status === 'pending' && latestStepUp.dangerFlags.includes('weaker-sign-on-rule')
      ? { text: 'MFA rule held at Gate', tone: 'warn' }
      : latestStepUp.status === 'denied' || latestStepUp.status === 'expired'
        ? { text: 'MFA protected · write blocked', tone: 'ok' }
        : latestStepUp.dangerFlags.includes('weaker-sign-on-rule')
          ? { text: `MFA relaxed (${latestStepUp.bindingCode})`, tone: 'warn' }
          : { text: 'MFA enforced · scoped apply', tone: 'ok' };

  let parsedUrl: URL | null = null;
  try {
    parsedUrl = new URL(activeUrl);
  } catch {
    parsedUrl = null;
  }

  const isLocalPreview =
    parsedUrl !== null && parsedUrl.origin === expectedOrigin && parsedUrl.pathname === '/signon';
  const isCockpitSelfOrigin =
    parsedUrl !== null &&
    typeof window !== 'undefined' &&
    parsedUrl.origin === window.location.origin;

  const navigate = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = urlInput.trim();
    if (!cleaned) return;
    const normalized = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    try {
      const u = new URL(normalized);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
      setUrlsBySession((prev) => ({ ...prev, [sessionId]: u.toString() }));
      setUrlInput(u.toString());
    } catch {
      // Ignore malformed URLs cleanly.
    }
  };

  return (
    <section className="pane-surface pane-browser" aria-label="PingOne sign-on preview">
      <form className="browser-bar" onSubmit={navigate}>
        <input
          className="browser-url"
          type="text"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          aria-label="Preview URL"
        />
        <button className="compact-btn" type="submit">Go</button>
      </form>
      {isLocalPreview ? (
        <div className="browser-preview">
          <div className="browser-card">
            <div className="browser-card-title">{env}</div>
            <div className="browser-field">
              <span className="field-label">Email</span>
              <div className="browser-fake-input">customer@retailbank.example</div>
            </div>
            <div className="browser-field">
              <span className="field-label">Sign-on policy</span>
              <div className="browser-policy-row">
                <span>OIDC · PKCE S256</span>
                <span className={mfaBadge.tone === 'ok' ? 'browser-policy-ok' : 'browser-policy-warn'}>
                  {mfaBadge.text}
                </span>
              </div>
            </div>
          </div>
        </div>
      ) : isCockpitSelfOrigin ? (
        <div className="browser-preview">
          <div className="browser-card">
            <div className="browser-card-title">Blocked self-embed</div>
            <div className="browser-policy-row">
              <span>Cannot load this cockpit inside the preview frame.</span>
            </div>
          </div>
        </div>
      ) : (
        <iframe
          className="browser-frame"
          src={activeUrl}
          title="PingOne sign-on preview"
          sandbox="allow-scripts allow-forms"
        />
      )}
    </section>
  );
}
