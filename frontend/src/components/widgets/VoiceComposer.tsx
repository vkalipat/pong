// Juice `.composer`: prompt input, harness controls with frosted popovers, local open-source voice input,
// and the audio-reactive dot-matrix LED waveform along the bottom edge.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useCockpit } from '../../lib/cockpitController';
import {
  checkLocalModelInstalled,
  createLocalSttClient,
  getLocalVoiceModel,
  LOCAL_VOICE_MODELS,
  type SttController,
} from '../../lib/localSttClient';
import { AGENT_HARNESS_MODES, CLAUDE_MODELS } from '../../lib/orgConfig';
import {
  generateSimulatedSpeechFrame,
  generateThinkingFrame,
  VoiceAudioCapture,
} from '../../lib/voiceEngine';
import type {
  AgentHarnessMode,
  ComposerAttachment,
  LocalVoiceModelId,
  VoiceVisualizerFrame,
} from '../../types/cockpit';

type PopoverId = 'attach' | 'model' | 'harness' | 'mcp' | 'voice';
type CaptureMode = 'pending' | 'live' | 'simulated' | null;

const DEMO_DICTATION =
  'A retail bank: customers sign in with email and password, and a sign-in from an anonymous network or after 30 days away asks for a second factor.';

/** Words that look like an attempt to answer a card by typing (SPEC-cockpit-draft2.md §9). */
const CARD_ANSWER_WORDS = /\b(approve[sd]?|approval|deny|denied|reject(ed)?|lgtm)\b/i;

const HARNESS_CHIP_LABEL: Record<AgentHarnessMode, string> = {
  'gate-enforced': 'Gate-Enforced',
  captain: 'Captain',
  worker: 'Worker',
  'read-only': 'Read-Only',
};

const SPEED_LABEL = { fast: 'Fast', balanced: 'Balanced', deep: 'Deep' } as const;

const KIND_LABEL: Record<ComposerAttachment['kind'], string> = {
  har: 'HAR',
  'terraform-spec': 'TF',
  'forgerock-export': 'FR',
  file: 'File',
  'mcp-resource': 'MCP',
};

const DEMO_ATTACHMENTS: readonly { readonly attachment: ComposerAttachment; readonly title: string; readonly sub: string }[] = [
  {
    attachment: { id: 'att-demo-har', name: 'signon-failure.har', kind: 'har', sizeLabel: '412 KB' },
    title: 'Network capture (.har)',
    sub: 'Failed sign-on from a support case',
  },
  {
    attachment: { id: 'att-demo-tf', name: 'bank-demo-tenant.tf', kind: 'terraform-spec', sizeLabel: '18 KB' },
    title: 'Terraform tenant spec',
    sub: 'Tested PingOne modules for bank-demo',
  },
  {
    attachment: { id: 'att-demo-forgerock', name: 'forgerock-am-export.json', kind: 'forgerock-export', sizeLabel: '2.1 MB' },
    title: 'ForgeRock export',
    sub: 'AM journeys and policies for migration triage',
  },
];

const MIN_FINAL_SAMPLES = 16000 * 0.3; // under 0.3 s of audio is a mis-click, not speech
const PARTIAL_INTERVAL_MS = 1500;
const SIM_WORD_MS = 210;
const SIM_FINALIZE_MS = 650;
const HINT_MS = 4500;

const DOT = 3; // Juice: 3px dots, 2.5px gap
const DOT_STEP = 5.5;
const LISTEN_GAIN = 1.3; // speech rarely saturates the analyser; lift it so the matrix uses its full height

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Sessions should list server ids, but demo fixtures list names; accept either. */
const isMcpOn = (enabled: readonly string[], server: { id: string; name: string }) =>
  enabled.includes(server.id) || enabled.includes(server.name);

const joinText = (a: string, b: string) => [a.trim(), b.trim()].filter(Boolean).join(' ');

const shortVoiceLabel = (label: string) => label.replace(/\s*\(English\)/, '');

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Juice's LED palette: teal on the left, blue/violet in the middle, pink/magenta on the right. */
function ledColor(normX: number, heightFrac: number): string {
  if (normX < 0.38) return heightFrac > 0.5 ? '#2dd4bf' : '#14b8a6';
  if (normX < 0.62) return heightFrac > 0.45 ? '#60a5fa' : '#8b5cf6';
  return heightFrac > 0.45 ? '#ec4899' : '#d946ef';
}

// ---------------------------------------------------------------------------
// Icons (Juice strokes)
// ---------------------------------------------------------------------------

const ChevronIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const CloseIcon = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </svg>
);

const CheckIcon = () => (
  <svg className="widget-pop-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const LockIcon = () => (
  <svg className="widget-gate-lock" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-label="Gated by PingOne">
    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  </svg>
);

// ---------------------------------------------------------------------------
// Popover: portalled so `.composer { overflow: hidden }` cannot clip it, anchored above the composer.
// ---------------------------------------------------------------------------

interface PopoverProps {
  readonly anchor: HTMLElement;
  readonly title: string;
  readonly onClose: (returnFocus: boolean) => void;
  readonly children: ReactNode;
}

function Popover({ anchor, title, onClose, children }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const top = anchor.closest('.composer')?.getBoundingClientRect().top ?? a.top;
      const width = ref.current?.offsetWidth ?? 300;
      setPos({
        left: Math.max(12, Math.min(a.left, window.innerWidth - width - 12)),
        bottom: window.innerHeight - top + 8,
      });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchor]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target) || anchor.contains(target)) return;
      onClose(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onClose(true);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [anchor, onClose]);

  useEffect(() => {
    const items = ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]');
    const checked = ref.current?.querySelector<HTMLElement>('[role^="menuitem"][aria-checked="true"]');
    (checked ?? items?.[0])?.focus();
  }, []);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
    if (items.length === 0) return;
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  return createPortal(
    <div
      ref={ref}
      className="widget-pop"
      role="menu"
      aria-label={title}
      style={pos ? { left: pos.left, bottom: pos.bottom } : { visibility: 'hidden' }}
      onKeyDown={onKeyDown}
    >
      <div className="widget-pop-title">{title}</div>
      {children}
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------
// Composer
// ---------------------------------------------------------------------------

interface LedSpark {
  x: number;
  y: number;
  vy: number;
  life: number;
  color: string;
}

export function VoiceComposer() {
  const { controller, vm } = useCockpit();
  const { composer, orgConfig } = vm.state;
  const session = vm.activeSession;
  const status = composer.voiceStatus;
  const listening = status === 'listening';
  const busy = listening || status === 'transcribing';

  const [open, setOpen] = useState<{ id: PopoverId; anchor: HTMLElement } | null>(null);
  const [installed, setInstalled] = useState<Partial<Record<LocalVoiceModelId, boolean>>>({});
  const [sentHint, setSentHint] = useState(false);

  const waveRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const captureRef = useRef<VoiceAudioCapture | null>(null);
  const modeRef = useRef<CaptureMode>(null);
  const sttRef = useRef<SttController | null>(null);
  const pendingFinalRef = useRef<string | null>(null);
  const partialReqIdsRef = useRef<Set<string>>(new Set());
  const localFilesRef = useRef<Map<string, File>>(new Map());
  const tokenRef = useRef(0); // bumps on start/cancel so stale async work is ignored
  const timersRef = useRef<{ words?: number; partial?: number; finalize?: number; hint?: number }>({});
  const statusRef = useRef(status);
  statusRef.current = status;

  const clearVoiceTimers = useCallback(() => {
    const t = timersRef.current;
    window.clearInterval(t.words);
    window.clearInterval(t.partial);
    window.clearTimeout(t.finalize);
    t.words = t.partial = t.finalize = undefined;
  }, []);

  // Probe /models/<id>/installed.json for every local model so the pill and popover show real readiness.
  useEffect(() => {
    let alive = true;
    for (const m of LOCAL_VOICE_MODELS) {
      void checkLocalModelInstalled(m.id).then((ok) => {
        if (alive) setInstalled((prev) => ({ ...prev, [m.id]: ok }));
      });
    }
    return () => {
      alive = false;
    };
  }, []);

  // A reload can leave a persisted "listening" status with no microphone behind it.
  useEffect(() => {
    const s = controller.getSnapshot().state.composer.voiceStatus;
    if (s === 'listening' || s === 'transcribing') controller.updateComposer({ voiceStatus: 'idle', liveTranscript: '' });
    const timers = timersRef.current;
    return () => {
      tokenRef.current += 1;
      clearVoiceTimers();
      window.clearTimeout(timers.hint);
      void captureRef.current?.dispose();
      captureRef.current = null;
      sttRef.current?.dispose();
      sttRef.current = null;
    };
  }, [controller, clearVoiceTimers]);

  const ensureStt = (): SttController | null => {
    if (sttRef.current) return sttRef.current;
    try {
      const stt = createLocalSttClient({
        onStatus: (s) => controller.updateComposer({ voiceModelStatus: s }),
        onProgress: (p) => controller.updateComposer({ voiceModelProgress: Math.round(p) }),
        onTranscript: ({ requestId, text, final }) => {
          const c = controller.getSnapshot().state.composer;
          if (!final) {
            if (!partialReqIdsRef.current.has(requestId)) return;
            partialReqIdsRef.current.delete(requestId);
            if (c.voiceStatus === 'listening' && modeRef.current === 'live') controller.updateComposer({ liveTranscript: text });
            return;
          }
          if (requestId !== pendingFinalRef.current) return;
          pendingFinalRef.current = null;
          controller.updateComposer({ draft: joinText(c.draft, text), liveTranscript: '', voiceStatus: 'idle' });
        },
        onError: (message, requestId) => {
          if (requestId === undefined) {
            controller.updateComposer({ voiceError: `Voice model failed to load: ${message}` });
            return;
          }
          if (requestId !== pendingFinalRef.current) return; // a failed live partial is harmless
          pendingFinalRef.current = null;
          controller.updateComposer({ voiceStatus: 'idle', liveTranscript: '', voiceError: `Transcription failed: ${message}` });
        },
      });
      stt.init(controller.getSnapshot().state.composer.voiceModelId);
      sttRef.current = stt;
      return stt;
    } catch {
      return null;
    }
  };

  const startSimulatedDictation = (token: number) => {
    modeRef.current = 'simulated';
    const words = DEMO_DICTATION.split(' ');
    let shown = 0;
    timersRef.current.words = window.setInterval(() => {
      if (token !== tokenRef.current) return;
      shown += 1;
      controller.updateComposer({ liveTranscript: words.slice(0, shown).join(' ') });
      if (shown >= words.length) {
        window.clearInterval(timersRef.current.words);
        timersRef.current.words = undefined;
        timersRef.current.finalize = window.setTimeout(() => void stopListening(), SIM_FINALIZE_MS);
      }
    }, SIM_WORD_MS);
  };

  const startListening = async () => {
    const token = ++tokenRef.current;
    partialReqIdsRef.current.clear();
    clearVoiceTimers();
    modeRef.current = 'pending';
    controller.updateComposer({ voiceStatus: 'listening', liveTranscript: '', voiceError: undefined });
    const capture = new VoiceAudioCapture();
    captureRef.current = capture;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('No microphone API');
      await capture.start();
    } catch {
      if (captureRef.current === capture) captureRef.current = null;
      void capture.dispose();
      // No device or permission denied: keep the visualizer alive with simulated speech and demo dictation.
      if (token === tokenRef.current) startSimulatedDictation(token);
      return;
    }
    if (token !== tokenRef.current) {
      if (captureRef.current === capture) captureRef.current = null;
      void capture.dispose();
      return;
    }
    modeRef.current = 'live';
    ensureStt();
    timersRef.current.partial = window.setInterval(() => {
      const stt = sttRef.current;
      const cap = captureRef.current;
      if (stt?.status === 'ready' && cap) {
        const reqId = stt.transcribe(cap.snapshot16k(), false);
        if (reqId !== null) partialReqIdsRef.current.add(reqId);
      }
    }, PARTIAL_INTERVAL_MS);
  };

  async function stopListening() {
    const mode = modeRef.current;
    modeRef.current = null;
    partialReqIdsRef.current.clear();
    if (mode === 'pending') {
      tokenRef.current += 1;
      clearVoiceTimers();
      void captureRef.current?.dispose();
      captureRef.current = null;
      controller.updateComposer({ voiceStatus: 'idle', liveTranscript: '' });
      return;
    }
    const token = tokenRef.current;
    clearVoiceTimers();

    if (mode === 'simulated') {
      controller.updateComposer({ voiceStatus: 'transcribing' });
      timersRef.current.finalize = window.setTimeout(() => {
        if (token !== tokenRef.current) return;
        const c = controller.getSnapshot().state.composer;
        controller.updateComposer({ draft: joinText(c.draft, DEMO_DICTATION), liveTranscript: '', voiceStatus: 'idle' });
      }, SIM_FINALIZE_MS);
      return;
    }

    const capture = captureRef.current;
    captureRef.current = null;
    if (!capture) {
      controller.updateComposer({ voiceStatus: 'idle', liveTranscript: '' });
      return;
    }
    controller.updateComposer({ voiceStatus: 'transcribing' });
    const audio = await capture.stop();
    if (token !== tokenRef.current) return;
    const stt = sttRef.current;
    if (!stt || audio.length < MIN_FINAL_SAMPLES) {
      controller.updateComposer({ voiceStatus: 'idle', liveTranscript: '' });
      return;
    }
    pendingFinalRef.current = stt.transcribe(audio, true);
  }

  const toggleMic = () => {
    if (status === 'transcribing') return;
    if (listening) void stopListening();
    else void startListening();
  };

  const cancel = () => {
    if (busy) {
      tokenRef.current += 1;
      partialReqIdsRef.current.clear();
      clearVoiceTimers();
      pendingFinalRef.current = null;
      modeRef.current = null;
      void captureRef.current?.dispose();
      captureRef.current = null;
      controller.updateComposer({ voiceStatus: 'idle', liveTranscript: '' });
    } else {
      controller.updateComposer({ draft: '', voiceError: undefined });
    }
  };

  const send = () => {
    const text = composer.draft.trim();
    if (!text || busy) return;
    if (CARD_ANSWER_WORDS.test(text)) {
      setSentHint(true);
      window.clearTimeout(timersRef.current.hint);
      timersRef.current.hint = window.setTimeout(() => setSentHint(false), HINT_MS);
    }
    const attachedFiles = composer.attachments.map((a) => {
      const f = localFilesRef.current.get(a.id);
      return f ? `${f.name} (${formatBytes(f.size)})` : `${a.name} (${a.sizeLabel})`;
    });
    const promptWithFiles = attachedFiles.length > 0 ? `${text}\n\n[Attached: ${attachedFiles.join(', ')}]` : text;
    controller.sendPrompt(promptWithFiles);
    for (const a of composer.attachments) {
      localFilesRef.current.delete(a.id);
      controller.removeAttachment(a.id);
    }
  };

  const onInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    send();
  };

  const togglePopover = (id: PopoverId) => (e: ReactMouseEvent<HTMLButtonElement>) => {
    const anchor = e.currentTarget;
    setOpen((cur) => (cur?.id === id ? null : { id, anchor }));
  };

  const openRef = useRef(open);
  openRef.current = open;
  const closePopover = useCallback((returnFocus: boolean) => {
    if (returnFocus) openRef.current?.anchor.focus();
    setOpen(null);
  }, []);

  const selectVoiceModel = (id: LocalVoiceModelId) => {
    if (id !== composer.voiceModelId) {
      controller.updateComposer({ voiceModelId: id, voiceModelProgress: 0, voiceError: undefined });
      sttRef.current?.init(id);
    }
    closePopover(true);
  };

  const onFilesPicked = (e: ChangeEvent<HTMLInputElement>) => {
    for (const f of Array.from(e.target.files ?? [])) {
      const id = `att-file-${f.name}-${f.size}-${f.lastModified}`;
      localFilesRef.current.set(id, f);
      controller.addAttachment({
        id,
        name: f.name,
        kind: 'file',
        sizeLabel: formatBytes(f.size),
      });
    }
    e.target.value = '';
  };

  // --- Waveform -------------------------------------------------------------
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const canvas = waveRef.current;
    if (!canvas) return;
    const sparks: LedSpark[] = [];
    let raf = 0;

    const renderOnce = (now: number) => {
      const ctx = canvas.getContext('2d');
      const rect = canvas.getBoundingClientRect();
      if (ctx && rect.width > 0) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.round(rect.width * dpr);
        const h = Math.round(rect.height * dpr);
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, rect.width, rect.height);

        const cols = Math.floor(rect.width / DOT_STEP);
        const rows = Math.floor(rect.height / DOT_STEP);
        const s = statusRef.current;
        let frame: VoiceVisualizerFrame;
        let scale = 1;
        if (s === 'listening') {
          scale = LISTEN_GAIN;
          const cap = captureRef.current;
          const mode = modeRef.current;
          if (mode === 'live' && cap) frame = cap.readFrame(now, cols);
          else if (mode === 'simulated') frame = generateSimulatedSpeechFrame(now, cols);
          else frame = generateThinkingFrame(now, cols);
        } else if (s === 'transcribing' || s === 'thinking') {
          frame = generateThinkingFrame(now, cols);
        } else {
          frame = generateThinkingFrame(now * 0.6, cols); // calm idle ripple
          scale = 0.3;
        }

        const heights: number[] = [];
        for (let c = 0; c < cols; c += 1) {
          const normX = c / cols;
          const activeRows = Math.min(rows, Math.round((frame.bars[c] ?? 0) * rows * scale));
          heights.push(activeRows);
          for (let r = 0; r < activeRows; r += 1) {
            const heightFrac = r / Math.max(1, rows);
            ctx.fillStyle = ledColor(normX, heightFrac);
            ctx.globalAlpha = 0.45 + (1 - heightFrac) * 0.55;
            ctx.fillRect(c * DOT_STEP + 2, rect.height - (r + 1) * DOT_STEP, DOT, DOT);
          }
        }

        // Onset sparks: a small dot lifts off the top of a column that just jumped.
        if (!reducedMotion) {
          for (const sp of frame.sparks) {
            if (sparks.length >= 48) break;
            if (sp.intensity < 0.3 || Math.random() > 0.35) continue; // keep sparks occasional
            const rowsLit = heights[sp.col] ?? 0;
            sparks.push({
              x: sp.col * DOT_STEP + 2,
              y: rect.height - (rowsLit + 1) * DOT_STEP,
              vy: -(0.5 + sp.intensity * 1.4),
              life: 0.6 + 0.4 * sp.intensity,
              color: ledColor(sp.col / Math.max(1, cols), 1),
            });
          }
        }
        for (let i = sparks.length - 1; i >= 0; i -= 1) {
          const p = sparks[i]!;
          p.y += p.vy;
          p.life *= 0.9;
          if (p.life < 0.05 || p.y < -DOT) {
            sparks.splice(i, 1);
            continue;
          }
          ctx.fillStyle = p.color;
          ctx.globalAlpha = p.life * 0.85;
          ctx.fillRect(p.x + 0.5, p.y, 2, 2);
        }
        ctx.globalAlpha = 1;
      }
    };

    if (reducedMotion) {
      renderOnce(0);
      const ro = new ResizeObserver(() => renderOnce(0));
      ro.observe(canvas);
      return () => ro.disconnect();
    }
    const tick = (now: number) => {
      renderOnce(now);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [reducedMotion, status]);

  // --- Derived labels -------------------------------------------------------
  const modelSpec = CLAUDE_MODELS.find((m) => m.id === (session?.model ?? orgConfig.defaultModel)) ?? CLAUDE_MODELS[0]!;
  const harnessMode = session?.harnessMode ?? 'gate-enforced';
  const mcpServers = orgConfig.importedSetup.mcpServers;
  const activeMcp = session ? mcpServers.filter((s) => isMcpOn(session.enabledMcpServers, s)).length : 0;
  const voiceSpec = getLocalVoiceModel(composer.voiceModelId);
  const voiceSuffix =
    composer.voiceModelStatus === 'downloading'
      ? `· Downloading ${composer.voiceModelProgress}%`
      : composer.voiceModelStatus === 'loading'
        ? '· Loading'
        : composer.voiceModelStatus === 'error'
          ? '· Error'
          : installed[voiceSpec.id] === true
            ? '· Local Ready'
            : installed[voiceSpec.id] === false
              ? '· Download'
              : '· Local';

  const inputValue = busy ? joinText(composer.draft, composer.liveTranscript) : composer.draft;
  const placeholder = listening ? 'Listening...' : status === 'transcribing' ? 'Transcribing locally...' : 'Ask me anything...';
  const showCardHint = sentHint || CARD_ANSWER_WORDS.test(composer.draft);
  const attachedIds = new Set(composer.attachments.map((a) => a.id));

  return (
    <div className="composer">
      {composer.attachments.length > 0 ? (
        <div className="composer-attachments">
          {composer.attachments.map((a) => (
            <span key={a.id} className="composer-attachment">
              <span className="att-kind">{KIND_LABEL[a.kind]}</span>
              <span className="att-name" title={a.name}>
                {a.name}
              </span>
              <span className="att-size">{a.sizeLabel}</span>
              <button
                type="button"
                className="att-remove"
                aria-label={`Remove ${a.name}`}
                onClick={() => {
                  localFilesRef.current.delete(a.id);
                  controller.removeAttachment(a.id);
                }}
              >
                <CloseIcon size={10} />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      <input
        className="composer-input"
        type="text"
        placeholder={placeholder}
        aria-label="Prompt or live voice transcription"
        value={inputValue}
        readOnly={busy}
        onChange={(e) => controller.updateComposer({ draft: e.target.value })}
        onKeyDown={onInputKeyDown}
      />

      {composer.voiceError ? (
        <div className="composer-hint composer-error" role="status">
          {composer.voiceError}
        </div>
      ) : showCardHint ? (
        <div className="composer-hint" role="status">
          <span className="hint-dot" aria-hidden="true" />
          Typed text never answers a card. Use the card's own buttons to approve, deny or choose.
        </div>
      ) : null}

      <div className="composer-controls">
        <div className="composer-left">
          <button
            className="round-btn"
            type="button"
            title="Attach file"
            aria-label="Attach file"
            aria-haspopup="menu"
            aria-expanded={open?.id === 'attach'}
            onClick={togglePopover('attach')}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>

          <button
            className="composer-chip"
            type="button"
            aria-haspopup="menu"
            aria-expanded={open?.id === 'model'}
            disabled={!session}
            onClick={togglePopover('model')}
          >
            {modelSpec.label}
            <ChevronIcon />
          </button>

          <button
            className="composer-chip mono"
            type="button"
            aria-haspopup="menu"
            aria-expanded={open?.id === 'harness'}
            disabled={!session}
            onClick={togglePopover('harness')}
          >
            {HARNESS_CHIP_LABEL[harnessMode]}
          </button>

          <button
            className="composer-chip"
            type="button"
            title="MCP Tools"
            aria-haspopup="menu"
            aria-expanded={open?.id === 'mcp'}
            disabled={!session}
            onClick={togglePopover('mcp')}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
              <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
              <line x1="12" y1="22.08" x2="12" y2="12" />
            </svg>
            MCP
            {activeMcp > 0 ? <span className="chip-count">{activeMcp}</span> : null}
          </button>
        </div>

        <div className="composer-right">
          <button
            className="local-pill"
            type="button"
            aria-haspopup="menu"
            aria-expanded={open?.id === 'voice'}
            onClick={togglePopover('voice')}
          >
            {shortVoiceLabel(voiceSpec.label)} <span>{voiceSuffix}</span>
          </button>

          <button
            className={listening ? 'round-btn voice-btn active' : 'round-btn voice-btn'}
            type="button"
            id="micToggle"
            aria-label={listening ? 'Stop listening' : 'Start voice input'}
            aria-pressed={listening}
            disabled={status === 'transcribing'}
            onClick={toggleMic}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              <line x1="12" y1="19" x2="12" y2="22" />
            </svg>
          </button>

          <button
            className="round-btn"
            type="button"
            id="cancelVoice"
            aria-label={busy ? 'Cancel voice input' : 'Clear draft'}
            onClick={cancel}
          >
            <CloseIcon />
          </button>
        </div>
      </div>

      <div className="waveform-wrap" role="img" aria-label="Live multicolor dot-matrix LED voice waveform">
        <canvas id="voiceWaveform" ref={waveRef} />
      </div>

      <input ref={fileRef} type="file" multiple hidden onChange={onFilesPicked} />

      {open?.id === 'attach' ? (
        <Popover anchor={open.anchor} title="Attach" onClose={closePopover}>
          {DEMO_ATTACHMENTS.map(({ attachment, title, sub }) => {
            const on = attachedIds.has(attachment.id);
            return (
              <button
                key={attachment.id}
                type="button"
                className="widget-pop-item"
                role="menuitemcheckbox"
                aria-checked={on}
                onClick={() => (on ? controller.removeAttachment(attachment.id) : controller.addAttachment(attachment))}
              >
                <span className="pop-label">{title}</span>
                <span className="pop-sub">
                  {sub} · <span className="mono">{attachment.name}</span>
                </span>
                <span className="pop-right">
                  <span className="widget-pop-badge">{attachment.sizeLabel}</span>
                  {on ? <CheckIcon /> : null}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            className="widget-pop-item"
            role="menuitem"
            onClick={() => {
              closePopover(false);
              fileRef.current?.click();
            }}
          >
            <span className="pop-label">Choose local file…</span>
            <span className="pop-sub">Attach a file from this computer</span>
          </button>
        </Popover>
      ) : null}

      {open?.id === 'model' && session ? (
        <Popover anchor={open.anchor} title="Model" onClose={closePopover}>
          {CLAUDE_MODELS.map((m) => (
            <button
              key={m.id}
              type="button"
              className="widget-pop-item"
              role="menuitemradio"
              aria-checked={m.id === session.model}
              onClick={() => {
                controller.updateSessionModel(session.id, m.id);
                closePopover(true);
              }}
            >
              <span className="pop-label">{m.label}</span>
              <span className="pop-sub">{m.description}</span>
              <span className="pop-right">
                <span className="widget-pop-badge">{Math.round(m.contextWindowTokens / 1_000_000)}M ctx</span>
                <span className={m.speedTier === 'fast' ? 'widget-pop-badge green' : m.speedTier === 'deep' ? 'widget-pop-badge amber' : 'widget-pop-badge'}>
                  {SPEED_LABEL[m.speedTier]}
                </span>
              </span>
            </button>
          ))}
        </Popover>
      ) : null}

      {open?.id === 'harness' && session ? (
        <Popover anchor={open.anchor} title="Harness mode" onClose={closePopover}>
          {AGENT_HARNESS_MODES.map((h) => (
            <button
              key={h.id}
              type="button"
              className="widget-pop-item"
              role="menuitemradio"
              aria-checked={h.id === session.harnessMode}
              onClick={() => {
                controller.updateSessionHarnessMode(session.id, h.id);
                closePopover(true);
              }}
            >
              <span className="pop-label">{HARNESS_CHIP_LABEL[h.id]}</span>
              <span className="pop-sub">{h.description}</span>
              <span className="pop-right">{h.id === session.harnessMode ? <CheckIcon /> : null}</span>
            </button>
          ))}
        </Popover>
      ) : null}

      {open?.id === 'mcp' && session ? (
        <Popover anchor={open.anchor} title={`MCP servers · ${activeMcp} on`} onClose={closePopover}>
          {mcpServers.length === 0 ? <div className="widget-pop-item pop-sub">No MCP servers imported.</div> : null}
          {mcpServers.map((s) => {
            const on = isMcpOn(session.enabledMcpServers, s);
            return (
              <button
                key={s.id}
                type="button"
                className="widget-pop-item"
                role="menuitemcheckbox"
                aria-checked={on}
                onClick={() => {
                  if (!on) return controller.toggleSessionMcpServer(session.id, s.id);
                  for (const key of new Set([s.id, s.name])) {
                    if (session.enabledMcpServers.includes(key)) controller.toggleSessionMcpServer(session.id, key);
                  }
                }}
              >
                <span className="pop-label">
                  {s.gatedByPingOne ? <LockIcon /> : null}
                  {s.name}
                </span>
                <span className="pop-sub mono" title={s.endpointOrCommand}>
                  {s.transport} · {s.endpointOrCommand}
                </span>
                <span className="pop-right">
                  {s.gatedByPingOne ? <span className="widget-pop-badge green">PingOne Gate</span> : null}
                  <span className={on ? 'widget-switch on' : 'widget-switch'} aria-hidden="true" />
                </span>
              </button>
            );
          })}
        </Popover>
      ) : null}

      {open?.id === 'voice' ? (
        <Popover anchor={open.anchor} title="Local voice model" onClose={closePopover}>
          {LOCAL_VOICE_MODELS.map((m) => {
            const ok = installed[m.id];
            return (
              <button
                key={m.id}
                type="button"
                className="widget-pop-item"
                role="menuitemradio"
                aria-checked={m.id === composer.voiceModelId}
                onClick={() => selectVoiceModel(m.id)}
              >
                <span className="pop-label">{m.label}</span>
                <span className="pop-sub">
                  {m.license} · ~{m.approxSizeMb} MB · {m.description}
                </span>
                <span className="pop-right">
                  <span className={ok ? 'widget-pop-badge green' : 'widget-pop-badge'}>
                    {ok === undefined ? 'Checking' : ok ? 'Installed' : 'Download'}
                  </span>
                  {m.id === composer.voiceModelId ? <CheckIcon /> : null}
                </span>
              </button>
            );
          })}
        </Popover>
      ) : null}
    </div>
  );
}
