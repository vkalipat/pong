// Inspora voice composer: frosted prompt card, model/harness/MCP/voice pills with frosted popovers, local
// open-source voice input, and the audio-reactive dot-matrix LED waveform rising from the bottom edge.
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

const DOT = 2.5; // Inspora: 2.5px LEDs, 1.8px gap
const DOT_STEP = 4.3;
const LISTEN_GAIN = 1.5; // speech rarely saturates the analyser; lift it so the matrix uses its full height

type Rgb = readonly [number, number, number];
/** Inspora LED spectrum, swept horizontally: emerald, cyan, blue, violet, magenta, pink, coral, orange. */
const LIVE_SPECTRUM: readonly Rgb[] = [
  [16, 185, 129],
  [34, 211, 238],
  [59, 130, 246],
  [139, 92, 246],
  [217, 70, 239],
  [236, 72, 153],
  [251, 113, 133],
  [251, 146, 60],
];
/** Cool sweep while the local model transcribes. */
const THINK_SPECTRUM: readonly Rgb[] = [
  [34, 211, 238],
  [103, 232, 249],
  [125, 211, 252],
  [165, 180, 252],
  [129, 140, 248],
];
const PEAK_TINT: Rgb = [129, 140, 248]; // violet-blue at the top of tall columns

function spectrumAt(spec: readonly Rgb[], t: number): Rgb {
  const u = ((t % 1) + 1) % 1;
  const pos = u * spec.length;
  const i = Math.floor(pos);
  const a = spec[i % spec.length]!;
  const b = spec[(i + 1) % spec.length]!;
  const f = pos - i;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

const rgba = (c: Rgb, a: number) => `rgba(${c[0] | 0}, ${c[1] | 0}, ${c[2] | 0}, ${a.toFixed(3)})`;

function ledHash(a: number, b: number): number {
  const h = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return h - Math.floor(h);
}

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
  <svg className="iv-pop-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const LockIcon = () => (
  <svg className="iv-gate-lock" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-label="Gated by PingOne">
    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  </svg>
);

// ---------------------------------------------------------------------------
// Popover: portalled so `.iv-composer { overflow: hidden }` cannot clip it, anchored above the composer.
// ---------------------------------------------------------------------------

interface PopoverProps {
  readonly anchor: HTMLElement;
  readonly title: string;
  readonly onClose: (returnFocus: boolean) => void;
  readonly children: ReactNode;
}

function Popover({ anchor, title, onClose, children }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number } | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const box = anchor.closest('.iv-composer')?.getBoundingClientRect() ?? a;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(ref.current?.offsetWidth ?? 300, vw - 24);
      const popHeight = ref.current?.offsetHeight ?? 240;
      const left = Math.max(12, Math.min(a.left, vw - width - 12));
      const spaceAbove = box.top - 16;
      const spaceBelow = vh - box.bottom - 16;
      if (spaceAbove >= Math.min(popHeight, 200) || spaceAbove >= spaceBelow) {
        setPos({ left, bottom: vh - box.top + 8, maxHeight: Math.max(120, Math.min(420, spaceAbove)) });
      } else {
        setPos({ left, top: box.bottom + 8, maxHeight: Math.max(120, Math.min(420, spaceBelow)) });
      }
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
    const target = checked ?? items?.[0] ?? ref.current;
    target?.focus();
  }, []);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      onClose(true);
      return;
    }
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
      className="iv-pop"
      role="menu"
      tabIndex={-1}
      aria-label={title}
      style={
        pos
          ? {
              left: pos.left,
              ...(pos.top !== undefined ? { top: pos.top } : { bottom: pos.bottom }),
              maxHeight: pos.maxHeight,
            }
          : { visibility: 'hidden' }
      }
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        const next = e.relatedTarget as Node | null;
        if (next && !ref.current?.contains(next) && !anchor.contains(next)) onClose(false);
      }}
    >
      <div className="iv-pop-title">{title}</div>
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
  const sttGenRef = useRef(0); // bumps when worker/model changes so stale worker callbacks are ignored
  const sessionIdRef = useRef<string | null>(session?.id ?? null);
  sessionIdRef.current = session?.id ?? null;
  const captureSessionIdRef = useRef<string | null>(null);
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

  // Cancel active capture or pending transcription if the user switches to a different agent session.
  useEffect(() => {
    if (captureSessionIdRef.current === null || captureSessionIdRef.current === (session?.id ?? null)) return;
    tokenRef.current += 1;
    partialReqIdsRef.current.clear();
    clearVoiceTimers();
    pendingFinalRef.current = null;
    modeRef.current = null;
    captureSessionIdRef.current = null;
    void captureRef.current?.dispose();
    captureRef.current = null;
    const s = controller.getSnapshot().state.composer.voiceStatus;
    if (s === 'listening' || s === 'transcribing') {
      controller.updateComposer({ voiceStatus: 'idle', liveTranscript: '' });
    }
  }, [session?.id, controller, clearVoiceTimers]);

  const ensureStt = (): SttController | null => {
    if (sttRef.current) return sttRef.current;
    const gen = ++sttGenRef.current;
    try {
      const stt = createLocalSttClient({
        onStatus: (s) => {
          if (gen !== sttGenRef.current) return;
          controller.updateComposer({ voiceModelStatus: s });
        },
        onProgress: (p) => {
          if (gen !== sttGenRef.current) return;
          controller.updateComposer({ voiceModelProgress: Math.round(p) });
        },
        onTranscript: ({ requestId, text, final }) => {
          if (gen !== sttGenRef.current) return;
          if (captureSessionIdRef.current !== sessionIdRef.current) return;
          const c = controller.getSnapshot().state.composer;
          if (!final) {
            if (!partialReqIdsRef.current.has(requestId)) return;
            partialReqIdsRef.current.delete(requestId);
            if (c.voiceStatus === 'listening' && modeRef.current === 'live') controller.updateComposer({ liveTranscript: text });
            return;
          }
          if (requestId !== pendingFinalRef.current) return;
          pendingFinalRef.current = null;
          captureSessionIdRef.current = null;
          controller.updateComposer({ draft: joinText(c.draft, text), liveTranscript: '', voiceStatus: 'idle' });
        },
        onError: (message, requestId) => {
          if (gen !== sttGenRef.current) return;
          if (requestId === undefined) {
            tokenRef.current += 1;
            partialReqIdsRef.current.clear();
            clearVoiceTimers();
            pendingFinalRef.current = null;
            modeRef.current = null;
            captureSessionIdRef.current = null;
            void captureRef.current?.dispose();
            captureRef.current = null;
            sttRef.current?.dispose();
            sttRef.current = null;
            sttGenRef.current += 1;
            controller.updateComposer({
              voiceStatus: 'idle',
              liveTranscript: '',
              voiceModelStatus: 'error',
              voiceError: `Voice model failed: ${message}`,
            });
            return;
          }
          if (requestId !== pendingFinalRef.current) return; // a failed live partial is harmless
          pendingFinalRef.current = null;
          captureSessionIdRef.current = null;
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
    captureSessionIdRef.current = sessionIdRef.current;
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
      captureSessionIdRef.current = null;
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
        if (token !== tokenRef.current || captureSessionIdRef.current !== sessionIdRef.current) return;
        captureSessionIdRef.current = null;
        const c = controller.getSnapshot().state.composer;
        controller.updateComposer({ draft: joinText(c.draft, DEMO_DICTATION), liveTranscript: '', voiceStatus: 'idle' });
      }, SIM_FINALIZE_MS);
      return;
    }

    const capture = captureRef.current;
    captureRef.current = null;
    if (!capture) {
      captureSessionIdRef.current = null;
      controller.updateComposer({ voiceStatus: 'idle', liveTranscript: '' });
      return;
    }
    controller.updateComposer({ voiceStatus: 'transcribing' });
    const audio = await capture.stop();
    if (token !== tokenRef.current) return;
    const stt = sttRef.current;
    if (!stt || audio.length < MIN_FINAL_SAMPLES) {
      captureSessionIdRef.current = null;
      controller.updateComposer({ voiceStatus: 'idle', liveTranscript: '' });
      return;
    }
    const finalReqId = stt.transcribe(audio, true);
    if (!finalReqId) {
      captureSessionIdRef.current = null;
      controller.updateComposer({ voiceStatus: 'idle', liveTranscript: '' });
      return;
    }
    pendingFinalRef.current = finalReqId;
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
      captureSessionIdRef.current = null;
      void captureRef.current?.dispose();
      captureRef.current = null;
      controller.updateComposer({ voiceStatus: 'idle', liveTranscript: '' });
    } else {
      controller.updateComposer({ draft: '', voiceError: undefined });
    }
  };

  const send = () => {
    const text = composer.draft.trim();
    if (!session || !text || busy) return;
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
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape' && (busy || composer.draft || composer.voiceError)) {
      e.preventDefault();
      cancel(); // cancels voice input, or clears the draft and any voice error
      return;
    }
    if (e.key !== 'Enter' || e.shiftKey) return;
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
    if (busy) return;
    if (id !== composer.voiceModelId) {
      pendingFinalRef.current = null;
      partialReqIdsRef.current.clear();
      sttGenRef.current += 1;
      sttRef.current?.dispose();
      sttRef.current = null;
      controller.updateComposer({
        voiceModelId: id,
        voiceModelStatus: installed[id] ? 'ready' : 'not-installed',
        voiceModelProgress: 0,
        voiceError: undefined,
      });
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

  // Hover/focus wakes a faint calm glow while idle (Inspora frames 00:05 and 00:13).
  const [engaged, setEngaged] = useState(false);

  useEffect(() => {
    const canvas = waveRef.current;
    if (!canvas) return;
    const sparks: LedSpark[] = [];
    let raf = 0;
    let heights: number[] = [];

    const renderOnce = (now: number): boolean => {
      const ctx = canvas.getContext('2d');
      const rect = canvas.getBoundingClientRect();
      if (!ctx || rect.width === 0) return false;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(rect.width * dpr);
      const h = Math.round(rect.height * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);

      const s = statusRef.current;
      const thinking = s === 'transcribing' || s === 'thinking';
      if (s !== 'listening' && !thinking && !engaged) return false; // clean edge at rest

      const cols = Math.floor(rect.width / DOT_STEP);
      const rows = Math.floor(rect.height / DOT_STEP);
      const half = Math.ceil(cols / 2) + 1;
      let frame: VoiceVisualizerFrame;
      let gain = 1;
      let fade = 1;
      if (s === 'listening') {
        gain = LISTEN_GAIN;
        const cap = captureRef.current;
        const mode = modeRef.current;
        if (mode === 'live' && cap) frame = cap.readFrame(now, half);
        else if (mode === 'simulated') frame = generateSimulatedSpeechFrame(now, half);
        else frame = generateThinkingFrame(now, half);
      } else if (thinking) {
        frame = generateThinkingFrame(now, half);
        gain = 0.8;
      } else {
        frame = generateThinkingFrame(now * 0.5, half); // calm idle ripple on hover/focus
        gain = 0.28;
        fade = 0.45;
      }

      // Mountain silhouette: the lowest (loudest) bins sit at a slowly drifting centre and the higher
      // bins spread outward, under a soft bell envelope, then a 3-tap smooth.
      const centre = cols * (0.5 + 0.1 * Math.sin(now / 2300));
      const raw: number[] = [];
      for (let c = 0; c < cols; c += 1) {
        const off = (c - centre) / (cols / 2);
        const d = Math.min(1, Math.abs(off));
        const idx = Math.min(half - 1, Math.round(d * (half - 1)) + (off > 0 ? 1 : 0));
        const env = Math.exp(-d * d * 2.4) * 0.88 + 0.12;
        raw.push((frame.bars[idx] ?? 0) * env * gain);
      }
      heights = raw.map((v, c) => {
        const sm = ((raw[c - 1] ?? v) + v * 2 + (raw[c + 1] ?? v)) / 4;
        return Math.min(rows, Math.pow(sm, 0.6) * rows); // lift quiet speech into a visible mound
      });

      const spectrum = thinking ? THINK_SPECTRUM : LIVE_SPECTRUM;
      const drift = thinking ? now / 2600 : now / 9000;
      const colorAt = (c: number): Rgb => spectrumAt(spectrum, c / cols + drift);
      const flicker = Math.floor(now / 90);

      // Ambient LED bloom painted under the silhouette.
      ctx.globalCompositeOperation = 'lighter';
      for (let c = 2; c < cols; c += 5) {
        const hc = heights[c] ?? 0;
        if (hc < 0.6) continue;
        const x = c * DOT_STEP + DOT / 2;
        const radius = hc * DOT_STEP * 1.5 + 12;
        const g = ctx.createRadialGradient(x, rect.height, 0, x, rect.height, radius);
        g.addColorStop(0, rgba(colorAt(c), 0.2 * fade));
        g.addColorStop(1, rgba(colorAt(c), 0));
        ctx.fillStyle = g;
        ctx.fillRect(x - radius, rect.height - radius, radius * 2, radius);
      }

      // LED dots: white-hot core at the base of loud columns, spectrum colour above, violet-blue at the peaks.
      for (let c = 0; c < cols; c += 1) {
        const hc = heights[c] ?? 0;
        const lit = Math.max(1, Math.ceil(hc));
        const base = colorAt(c);
        const intensity = hc / Math.max(1, rows);
        for (let r = 0; r < lit; r += 1) {
          const u = r / Math.max(1, hc); // 0 at the bottom, 1 at the column top
          if (r > 0 && ledHash(c + flicker * 0.13, r) > 1 - u * u * 0.55) continue; // dither the crest
          if (r === 0 && hc < 1 && ledHash(c, flicker) > 0.55 + intensity) continue; // sparse baseline
          let col = mixRgb(base, PEAK_TINT, Math.max(0, u - 0.55) * (thinking ? 0.3 : 0.9));
          const core = thinking ? 0 : Math.max(0, 1 - r / 3) * Math.min(1, intensity * 2.2);
          col = mixRgb(col, [255, 255, 255], core * 0.85);
          const alpha = (0.4 + 0.6 * (1 - u * 0.65)) * fade * (r === 0 && hc < 1 ? 0.45 : 1);
          ctx.fillStyle = rgba(col, Math.min(1, alpha));
          ctx.fillRect(c * DOT_STEP, rect.height - (r + 1) * DOT_STEP + (DOT_STEP - DOT), DOT, DOT);
        }
      }
      ctx.globalCompositeOperation = 'source-over';

      // Single-dot sparks lift off energetic peaks.
      if (!reducedMotion && s === 'listening') {
        for (const sp of frame.sparks) {
          if (sparks.length >= 40) break;
          if (sp.intensity < 0.3 || Math.random() > 0.3) continue;
          const c = Math.round(centre + (Math.random() < 0.5 ? -1 : 1) * (sp.col / half) * (cols / 2));
          if (c < 0 || c >= cols) continue;
          sparks.push({
            x: c * DOT_STEP,
            y: rect.height - (Math.ceil(heights[c] ?? 0) + 2) * DOT_STEP,
            vy: -(0.25 + sp.intensity * 0.6),
            life: 0.55 + 0.4 * sp.intensity,
            color: rgba(colorAt(c), 1),
          });
        }
      }
      for (let i = sparks.length - 1; i >= 0; i -= 1) {
        const p = sparks[i]!;
        p.y += p.vy;
        p.life *= 0.93;
        if (p.life < 0.05 || p.y < -DOT) {
          sparks.splice(i, 1);
          continue;
        }
        ctx.fillStyle = p.color;
        ctx.globalAlpha = p.life * 0.8;
        ctx.fillRect(p.x, Math.round(p.y / DOT_STEP) * DOT_STEP + (DOT_STEP - DOT), DOT, DOT);
      }
      ctx.globalAlpha = 1;
      return true;
    };

    if (reducedMotion) {
      renderOnce(0);
      const ro = new ResizeObserver(() => renderOnce(0));
      ro.observe(canvas);
      return () => ro.disconnect();
    }
    const tick = (now: number) => {
      raf = renderOnce(now) ? requestAnimationFrame(tick) : 0;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [reducedMotion, status, engaged]);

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
  const placeholder = listening ? 'Listening...' : status === 'transcribing' ? 'Thinking...' : 'Ask me anything...';
  const showCardHint = sentHint || CARD_ANSWER_WORDS.test(composer.draft);
  const attachedIds = new Set(composer.attachments.map((a) => a.id));
  const canSend = Boolean(session) && !busy && composer.draft.trim().length > 0;

  return (
    <div
      className="iv-composer"
      data-voice={status}
      onPointerEnter={() => setEngaged(true)}
      onPointerLeave={() => setEngaged(false)}
      onFocus={() => setEngaged(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setEngaged(false);
      }}
    >
      {composer.attachments.length > 0 ? (
        <div className="iv-attachments">
          {composer.attachments.map((a) => (
            <span key={a.id} className="iv-attachment">
              <span className="iv-att-kind">{KIND_LABEL[a.kind]}</span>
              <span className="iv-att-name" title={a.name}>
                {a.name}
              </span>
              <span className="iv-att-size">{a.sizeLabel}</span>
              <button
                type="button"
                className="iv-att-remove"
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

      <div className="iv-input-area">
        <input
          className="iv-input"
          type="text"
          placeholder={placeholder}
          aria-label="Prompt or live voice transcription"
          value={inputValue}
          readOnly={busy}
          onChange={(e) => controller.updateComposer({ draft: e.target.value })}
          onKeyDown={onInputKeyDown}
        />
      </div>

      {composer.voiceError ? (
        <div className="iv-hint is-error" role="status">
          {composer.voiceError}
        </div>
      ) : showCardHint ? (
        <div className="iv-hint" role="status">
          <span className="iv-hint-dot" aria-hidden="true" />
          Typed text never answers a card. Use the card's own buttons to approve, deny or choose.
        </div>
      ) : null}

      <div className="iv-controls">
        <div className="iv-left">
          <button
            className="iv-round"
            type="button"
            title="Attach file"
            aria-label="Attach file"
            aria-haspopup="menu"
            aria-expanded={open?.id === 'attach'}
            onClick={togglePopover('attach')}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>

          <button
            className="iv-pill"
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
            className="iv-pill"
            type="button"
            aria-haspopup="menu"
            aria-expanded={open?.id === 'harness'}
            disabled={!session}
            onClick={togglePopover('harness')}
          >
            {HARNESS_CHIP_LABEL[harnessMode]}
            <ChevronIcon />
          </button>

          <button
            className="iv-pill"
            type="button"
            title="MCP Tools"
            aria-haspopup="menu"
            aria-expanded={open?.id === 'mcp'}
            disabled={!session}
            onClick={togglePopover('mcp')}
          >
            MCP
            {activeMcp > 0 ? <span className="iv-pill-count">{activeMcp}</span> : null}
          </button>

          <button
            className="iv-pill is-voice"
            type="button"
            aria-haspopup="menu"
            aria-expanded={open?.id === 'voice'}
            onClick={togglePopover('voice')}
          >
            <span className={installed[voiceSpec.id] ? 'iv-ready-dot on' : 'iv-ready-dot'} aria-hidden="true" />
            {shortVoiceLabel(voiceSpec.label)} <span className="iv-pill-dim">{voiceSuffix}</span>
          </button>
        </div>

        <div className="iv-right">
          {busy ? (
            <>
              <button
                className="iv-round"
                type="button"
                id="micToggle"
                aria-label={listening ? 'Stop listening' : 'Transcribing'}
                aria-pressed={listening}
                disabled={status === 'transcribing'}
                onClick={toggleMic}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 2.5a3 3 0 0 0-3 3v6.5a3 3 0 0 0 6 0V5.5a3 3 0 0 0-3-3Z" />
                  <path d="M18.5 10.5v1.5a6.5 6.5 0 0 1-13 0v-1.5" />
                  <line x1="12" y1="18.5" x2="12" y2="21.5" />
                </svg>
              </button>
              <button className="iv-round" type="button" id="cancelVoice" aria-label="Cancel voice input" onClick={cancel}>
                <CloseIcon size={15} />
              </button>
            </>
          ) : (
            <>
              {canSend ? (
                <button className="iv-send" type="button" aria-label="Send prompt" onClick={send}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <line x1="12" y1="19" x2="12" y2="5" />
                    <polyline points="5 12 12 5 19 12" />
                  </svg>
                </button>
              ) : null}
              <button
                className="iv-round"
                type="button"
                id="micToggle"
                aria-label="Start voice input"
                aria-pressed={false}
                onClick={toggleMic}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <line x1="6" y1="10" x2="6" y2="14" />
                  <line x1="10" y1="6.5" x2="10" y2="17.5" />
                  <line x1="14" y1="8.5" x2="14" y2="15.5" />
                  <line x1="18" y1="10.5" x2="18" y2="13.5" />
                </svg>
              </button>
            </>
          )}
        </div>
      </div>

      <canvas className="iv-wave" id="voiceWaveform" ref={waveRef} role="img" aria-label="Live multicolor dot-matrix LED voice waveform" />
      <input ref={fileRef} type="file" multiple hidden onChange={onFilesPicked} />

      {open?.id === 'attach' ? (
        <Popover anchor={open.anchor} title="Attach" onClose={closePopover}>
          {DEMO_ATTACHMENTS.map(({ attachment, title, sub }) => {
            const on = attachedIds.has(attachment.id);
            return (
              <button
                key={attachment.id}
                type="button"
                className="iv-pop-item"
                role="menuitemcheckbox"
                aria-checked={on}
                onClick={() => (on ? controller.removeAttachment(attachment.id) : controller.addAttachment(attachment))}
              >
                <span className="pop-label">{title}</span>
                <span className="pop-sub">
                  {sub} · <span className="mono">{attachment.name}</span>
                </span>
                <span className="pop-right">
                  <span className="iv-pop-badge">{attachment.sizeLabel}</span>
                  {on ? <CheckIcon /> : null}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            className="iv-pop-item"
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
              className="iv-pop-item"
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
                <span className="iv-pop-badge">{Math.round(m.contextWindowTokens / 1_000_000)}M ctx</span>
                <span className={m.speedTier === 'fast' ? 'iv-pop-badge green' : m.speedTier === 'deep' ? 'iv-pop-badge amber' : 'iv-pop-badge'}>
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
              className="iv-pop-item"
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
          {mcpServers.length === 0 ? <div className="iv-pop-item pop-sub">No MCP servers imported.</div> : null}
          {mcpServers.map((s) => {
            const on = isMcpOn(session.enabledMcpServers, s);
            return (
              <button
                key={s.id}
                type="button"
                className="iv-pop-item"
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
                  {s.gatedByPingOne ? <span className="iv-pop-badge green">PingOne Gate</span> : null}
                  <span className={on ? 'iv-switch on' : 'iv-switch'} aria-hidden="true" />
                </span>
              </button>
            );
          })}
        </Popover>
      ) : null}

      {open?.id === 'voice' ? (
        <Popover anchor={open.anchor} title={busy ? 'Local voice model (stop recording to switch)' : 'Local voice model'} onClose={closePopover}>
          {LOCAL_VOICE_MODELS.map((m) => {
            const ok = installed[m.id];
            return (
              <button
                key={m.id}
                type="button"
                className="iv-pop-item"
                role="menuitemradio"
                aria-checked={m.id === composer.voiceModelId}
                disabled={busy}
                onClick={() => selectVoiceModel(m.id)}
              >
                <span className="pop-label">{m.label}</span>
                <span className="pop-sub">
                  {m.license} · ~{m.approxSizeMb} MB · {m.description}
                </span>
                <span className="pop-right">
                  <span className={ok ? 'iv-pop-badge green' : 'iv-pop-badge'}>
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
