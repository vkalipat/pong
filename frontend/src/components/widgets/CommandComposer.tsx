// Pong CommandComposer powered by voice-glow (VoiceBeam + useMicrophone),
// thinking-orbs (ThinkingOrb), 4px PixelGridPopover dropdowns, inline ReasoningEffortControl,
// and local open-source Moonshine STT.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { VoiceBeam, useMicrophone, type VoiceBeamMotion } from 'voice-glow';
import { ThinkingOrb } from 'thinking-orbs';
import { PixelGridPopover } from './PixelGridPopover';
import { ReasoningEffortControl } from './ReasoningEffortControl';
import { useCockpit } from '../../lib/cockpitController';
import {
  BUILTIN_TOOLS,
  canEnableMcpOnSession,
  getCustomMcpServers,
  isMcpServerEnabledOnSession,
} from '../../lib/toolRegistry';
import {
  checkLocalModelInstalled,
  createLocalSttClient,
  LOCAL_VOICE_MODELS,
  type SttController,
} from '../../lib/localSttClient';
import { CLAUDE_MODELS, THINKING_EFFORTS } from '../../lib/orgConfig';
import {
  generateSimulatedSpeechFrame,
  VoiceAudioCapture,
} from '../../lib/voiceEngine';
import type { ComposerAttachment } from '../../types/cockpit';
import type { SettingsTabId } from '../modals';

type PopoverId = 'attach' | 'model' | 'effort' | 'tools';
type CaptureMode = 'pending' | 'live' | 'simulated' | null;

const DEMO_DICTATION =
  'A retail bank: customers sign in with email and password, and a sign-in from an anonymous network or after 30 days away asks for a second factor.';

const CARD_ANSWER_WORDS = /\b(approve[sd]?|approval|deny|denied|reject(ed)?|lgtm)\b/i;

const DEMO_ATTACHMENTS: readonly { readonly attachment: ComposerAttachment; readonly title: string }[] = [
  { attachment: { id: 'att-demo-har', name: 'signon-failure.har', kind: 'har', sizeLabel: '412 KB' }, title: 'signon-failure.har' },
  { attachment: { id: 'att-demo-tf', name: 'bank-demo-tenant.tf', kind: 'terraform-spec', sizeLabel: '18 KB' }, title: 'bank-demo-tenant.tf' },
  { attachment: { id: 'att-demo-forgerock', name: 'forgerock-am-export.json', kind: 'forgerock-export', sizeLabel: '2.1 MB' }, title: 'forgerock-am-export.json' },
];

const MIN_FINAL_SAMPLES = 16000 * 0.3;
const PARTIAL_INTERVAL_MS = 1500;
const SIM_WORD_MS = 210;
const SIM_FINALIZE_MS = 650;
const HINT_MS = 4500;

const joinText = (a: string, b: string) => [a.trim(), b.trim()].filter(Boolean).join(' ');

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

const shortModelLabel = (label: string) => label.replace(/^Claude\s+/i, '');

const ChevronIcon = () => (
  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
  <svg className="iv-pop-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const POPOVER_LABELS: Readonly<Record<PopoverId, string>> = {
  attach: 'Attach',
  model: 'Model',
  effort: 'Reasoning effort',
  tools: 'Tools',
};

export interface CommandComposerProps {
  readonly onOpenSettings?: (tab?: SettingsTabId) => void;
  readonly modalOpen?: boolean;
}

export function CommandComposer({ onOpenSettings, modalOpen = false }: CommandComposerProps) {
  const { controller, vm } = useCockpit();
  const { composer, orgConfig } = vm.state;
  const session = vm.activeSession;
  const status = composer.voiceStatus;
  const listening = status === 'listening';
  const transcribing = status === 'transcribing';
  const busy = listening || transcribing;

  const mic = useMicrophone();

  const [open, setOpen] = useState<{ id: PopoverId; anchor: HTMLElement } | null>(null);
  const [sentHint, setSentHint] = useState(false);
  const [engaged, setEngaged] = useState(false);

  const micBtnRef = useRef<HTMLButtonElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const captureRef = useRef<VoiceAudioCapture | null>(null);
  const modeRef = useRef<CaptureMode>(null);
  const sttRef = useRef<SttController | null>(null);
  const pendingFinalRef = useRef<string | null>(null);
  const partialReqIdsRef = useRef<Set<string>>(new Set());
  const localFilesRef = useRef<Map<string, File>>(new Map());
  const tokenRef = useRef(0);
  const sttGenRef = useRef(0);
  const sessionIdRef = useRef<string | null>(session?.id ?? null);
  sessionIdRef.current = session?.id ?? null;
  const captureSessionIdRef = useRef<string | null>(null);
  const timersRef = useRef<{ words?: number; partial?: number; finalize?: number; hint?: number }>({});
  const activeStreamRef = useRef<MediaStream | null>(null);
  const micPendingRef = useRef<Promise<MediaStream | null> | null>(null);
  const simLevelRef = useRef(0);
  const transcribingRef = useRef(false);
  transcribingRef.current = transcribing;

  const beamMotion = useCallback((): VoiceBeamMotion | null => {
    if (!transcribingRef.current) return null;
    const t = performance.now() * 0.0026;
    return {
      gather: 1,
      offset: Math.sin(t) * 0.72,
      stretch: 0.32,
      heldLevel: 0.76,
    };
  }, []);

  const clearVoiceTimers = useCallback(() => {
    const t = timersRef.current;
    window.clearInterval(t.words);
    window.clearInterval(t.partial);
    window.clearTimeout(t.finalize);
    t.words = t.partial = t.finalize = undefined;
  }, []);

  // Auto-select an installed local speech model if the default is missing offline
  useEffect(() => {
    let alive = true;
    const currentId = controller.getSnapshot().state.composer.voiceModelId;
    void (async () => {
      if (await checkLocalModelInstalled(currentId)) return;
      for (const m of LOCAL_VOICE_MODELS) {
        if (m.id === currentId) continue;
        if (await checkLocalModelInstalled(m.id)) {
          if (alive) controller.updateComposer({ voiceModelId: m.id, voiceModelStatus: 'ready' });
          return;
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [controller]);

  // Drive VoiceBeam level smoothly during simulated listening and transcribing
  useEffect(() => {
    if ((!listening && !transcribing) || (listening && mic.stream)) {
      simLevelRef.current = 0;
      return;
    }
    let raf = 0;
    const tick = (now: number) => {
      if (transcribing) {
        simLevelRef.current = 0.56 + 0.24 * Math.sin(now * 0.005);
      } else {
        const frame = generateSimulatedSpeechFrame(now, 16);
        const peak = Math.max(...frame.bars);
        simLevelRef.current = Math.min(1, 0.44 + peak * 0.72);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      simLevelRef.current = 0;
    };
  }, [listening, transcribing, mic.stream]);

  // Reset stale persisted listening status on mount and dispose on unmount
  useEffect(() => {
    const s = controller.getSnapshot().state.composer.voiceStatus;
    if (s === 'listening' || s === 'transcribing') controller.updateComposer({ voiceStatus: 'idle', liveTranscript: '' });
    const timers = timersRef.current;
    return () => {
      tokenRef.current += 1;
      clearVoiceTimers();
      window.clearTimeout(timers.hint);
      activeStreamRef.current?.getTracks().forEach((t) => t.stop());
      activeStreamRef.current = null;
      void captureRef.current?.dispose();
      captureRef.current = null;
      sttRef.current?.dispose();
      sttRef.current = null;
    };
  }, [controller, clearVoiceTimers]);

  // Cancel active voice work if the user switches sessions
  useEffect(() => {
    if (captureSessionIdRef.current === null || captureSessionIdRef.current === (session?.id ?? null)) return;
    tokenRef.current += 1;
    partialReqIdsRef.current.clear();
    clearVoiceTimers();
    pendingFinalRef.current = null;
    modeRef.current = null;
    captureSessionIdRef.current = null;
    activeStreamRef.current?.getTracks().forEach((t) => t.stop());
    activeStreamRef.current = null;
    mic.stop();
    void captureRef.current?.dispose();
    captureRef.current = null;
    const s = controller.getSnapshot().state.composer.voiceStatus;
    if (s === 'listening' || s === 'transcribing') {
      controller.updateComposer({ voiceStatus: 'idle', liveTranscript: '' });
    }
  }, [session?.id, controller, clearVoiceTimers, mic]);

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
            mic.stop();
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
          if (requestId !== pendingFinalRef.current) return;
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
    if (micPendingRef.current || modeRef.current !== null) return;
    const token = ++tokenRef.current;
    captureSessionIdRef.current = sessionIdRef.current;
    partialReqIdsRef.current.clear();
    clearVoiceTimers();
    modeRef.current = 'pending';
    controller.updateComposer({ voiceStatus: 'listening', liveTranscript: '', voiceError: undefined });

    const req = mic.start();
    micPendingRef.current = req;
    const stream = await req.finally(() => {
      if (micPendingRef.current === req) micPendingRef.current = null;
    });
    if (token !== tokenRef.current) {
      stream?.getTracks().forEach((t) => t.stop());
      if (activeStreamRef.current === null || activeStreamRef.current === stream) mic.stop();
      return;
    }
    if (!stream) {
      startSimulatedDictation(token);
      return;
    }
    activeStreamRef.current = stream;

    const capture = new VoiceAudioCapture();
    captureRef.current = capture;
    try {
      await capture.start(stream);
    } catch {
      if (captureRef.current === capture) captureRef.current = null;
      void capture.dispose();
      stream.getTracks().forEach((t) => t.stop());
      if (activeStreamRef.current === stream) activeStreamRef.current = null;
      mic.stop();
      if (token === tokenRef.current) startSimulatedDictation(token);
      return;
    }
    if (token !== tokenRef.current) {
      if (captureRef.current === capture) captureRef.current = null;
      void capture.dispose();
      stream.getTracks().forEach((t) => t.stop());
      if (activeStreamRef.current === stream) activeStreamRef.current = null;
      mic.stop();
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
    activeStreamRef.current?.getTracks().forEach((t) => t.stop());
    activeStreamRef.current = null;
    mic.stop();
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
    if (transcribing) return;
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
      activeStreamRef.current?.getTracks().forEach((t) => t.stop());
      activeStreamRef.current = null;
      mic.stop();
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
      cancel();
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

  useEffect(() => {
    if (modalOpen) setOpen(null);
  }, [modalOpen]);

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

  const modelSpec = CLAUDE_MODELS.find((m) => m.id === (session?.model ?? orgConfig.defaultModel)) ?? CLAUDE_MODELS[0]!;
  const effortId = session?.thinkingEffort ?? 'medium';
  const effortIndex = Math.max(0, THINKING_EFFORTS.findIndex((e) => e.id === effortId));
  const effortSpec = THINKING_EFFORTS[effortIndex] ?? THINKING_EFFORTS[2]!;

  // Show custom MCP connectors here (PingOne is already a first-class tool above).
  const customMcpServers = getCustomMcpServers(orgConfig);
  const activeCustomMcp = session
    ? customMcpServers.filter((s) => isMcpServerEnabledOnSession(session, s)).length
    : 0;
  const activeSelectableTools = session
    ? BUILTIN_TOOLS.filter((t) =>
        t.id === 'pingone'
          ? session.allowedTools.includes('pingone') && session.enabledMcpServers.includes('mcp-pong-gate')
          : session.allowedTools.includes(t.id),
      ).length
    : 0;
  const activeToolsCount = activeSelectableTools + activeCustomMcp;

  const inputValue = busy ? joinText(composer.draft, composer.liveTranscript) : composer.draft;
  const placeholder = listening ? 'Listening...' : transcribing ? 'Transcribing...' : 'Ask anything...';
  const showCardHint = sentHint || CARD_ANSWER_WORDS.test(composer.draft);
  const attachedIds = new Set(composer.attachments.map((a) => a.id));
  const canSend = Boolean(session) && !busy && composer.draft.trim().length > 0;

  return (
    <VoiceBeam
      className="iv-beam-host"
      type="default"
      look="dither"
      colorVariant={transcribing ? 'ice' : 'colorful'}
      theme="dark"
      stream={listening ? mic.stream : null}
      level={listening && mic.stream ? undefined : () => simLevelRef.current}
      motion={transcribing ? beamMotion : null}
      active={busy || engaged}
      idle={listening ? 0.42 : transcribing ? 0.45 : engaged ? 0.14 : 0}
      reach={1.65}
      spread={1.2}
      brightness={1.35}
      saturation={1.2}
      strength={1}
      pixelGlow={0.68}
      pixelDust={1.35}
      pixelMagnet={0.75}
      pixelExitTarget={micBtnRef.current}
    >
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
        {composer.attachments.length > 0 && (
          <div className="iv-attachments">
            {composer.attachments.map((a) => (
              <span key={a.id} className="iv-attachment">
                <span className="iv-att-name" title={a.name}>{a.name}</span>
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
        )}

        <div className="iv-input-area">
          {transcribing && (
            <span className="iv-input-orb" aria-hidden="true">
              <ThinkingOrb state="composing" size={20} theme="dark" />
            </span>
          )}
          <input
            className="iv-input"
            type="text"
            placeholder={placeholder}
            aria-label="Prompt or voice transcription"
            value={inputValue}
            readOnly={busy}
            onChange={(e) => controller.updateComposer({ draft: e.target.value })}
            onKeyDown={onInputKeyDown}
          />
        </div>

        {composer.voiceError ? (
          <div className="iv-hint is-error" role="status">{composer.voiceError}</div>
        ) : showCardHint ? (
          <div className="iv-hint" role="status">
            Use the card buttons to approve, deny, or choose.
          </div>
        ) : null}

        <div className="iv-controls">
          <div className="iv-left">
            <button
              className="iv-round iv-plus"
              type="button"
              title="Attach"
              aria-label="Attach file"
              aria-haspopup="menu"
              aria-expanded={open?.id === 'attach'}
              onClick={togglePopover('attach')}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>

            <button
              className="iv-link-btn"
              type="button"
              aria-haspopup="menu"
              aria-expanded={open?.id === 'model'}
              disabled={!session}
              onClick={togglePopover('model')}
            >
              <span>{shortModelLabel(modelSpec.label)}</span>
              <ChevronIcon />
            </button>

            <button
              className="iv-link-btn"
              type="button"
              aria-haspopup="dialog"
              aria-expanded={open?.id === 'effort'}
              aria-label={`Reasoning effort: ${effortSpec.label}`}
              title={`Effort: ${effortSpec.label}`}
              disabled={!session}
              onClick={togglePopover('effort')}
            >
              <span className="iv-effort-dot" data-level={effortIndex} aria-hidden="true" />
              <span>{effortSpec.label}</span>
              <ChevronIcon />
            </button>

            <button
              className="iv-link-btn"
              type="button"
              aria-haspopup="menu"
              aria-expanded={open?.id === 'tools'}
              disabled={!session}
              onClick={togglePopover('tools')}
            >
              <span>Tools{activeToolsCount > 0 ? ` · ${activeToolsCount}` : ''}</span>
              <ChevronIcon />
            </button>
          </div>

          <div className="iv-right">
            {canSend && (
              <button className="iv-send" type="button" aria-label="Send prompt" onClick={send}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="12" y1="19" x2="12" y2="5" />
                  <polyline points="5 12 12 5 19 12" />
                </svg>
              </button>
            )}
            <button
              ref={micBtnRef}
              className={`iv-round iv-voice-btn${listening ? ' is-live' : ''}`}
              type="button"
              id="micToggle"
              aria-label={listening ? 'Stop listening' : transcribing ? 'Transcribing' : 'Start voice input'}
              aria-pressed={listening}
              disabled={transcribing}
              onClick={toggleMic}
            >
              {busy ? (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 2.5a3 3 0 0 0-3 3v6.5a3 3 0 0 0 6 0V5.5a3 3 0 0 0-3-3Z" />
                  <path d="M18.5 10.5v1.5a6.5 6.5 0 0 1-13 0v-1.5" />
                  <line x1="12" y1="18.5" x2="12" y2="21.5" />
                </svg>
              ) : (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <line x1="6" y1="10" x2="6" y2="14" />
                  <line x1="10" y1="6.5" x2="10" y2="17.5" />
                  <line x1="14" y1="8.5" x2="14" y2="15.5" />
                  <line x1="18" y1="10.5" x2="18" y2="13.5" />
                </svg>
              )}
            </button>
            {busy && (
              <button
                className="iv-round iv-voice-btn"
                type="button"
                id="cancelVoice"
                aria-label="Cancel voice input"
                onClick={cancel}
              >
                <CloseIcon size={15} />
              </button>
            )}
          </div>
        </div>

        <input ref={fileRef} type="file" multiple hidden onChange={onFilesPicked} />

        <PixelGridPopover
          open={open !== null && (open.id === 'attach' || Boolean(session))}
          anchor={open?.anchor ?? null}
          menuKey={open?.id ?? 'closed'}
          label={open ? POPOVER_LABELS[open.id] : 'Menu'}
          role={open?.id === 'effort' ? 'dialog' : 'menu'}
          className={open?.id === 'effort' ? 'iv-pop iv-pop-effort' : 'iv-pop'}
          clearanceSelector=".iv-composer"
          onClose={closePopover}
        >
          {open?.id === 'attach' && (
            <>
              {DEMO_ATTACHMENTS.map(({ attachment, title }) => {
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
                    <span className="pop-right">{on ? <CheckIcon /> : null}</span>
                  </button>
                );
              })}
              <div className="iv-pop-sep" />
              <button
                type="button"
                className="iv-pop-item"
                role="menuitem"
                onClick={() => {
                  closePopover(false);
                  fileRef.current?.click();
                }}
              >
                <span className="pop-label">Local file…</span>
              </button>
            </>
          )}

          {open?.id === 'model' && session && (
            <>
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
                  <span className="pop-label">{shortModelLabel(m.label)}</span>
                  <span className="pop-right">{m.id === session.model ? <CheckIcon /> : null}</span>
                </button>
              ))}
            </>
          )}

          {open?.id === 'effort' && session && <ReasoningEffortControl compact />}

          {open?.id === 'tools' && session && (
            <>
              {BUILTIN_TOOLS.map((t) => {
                const on =
                  t.id === 'pingone'
                    ? session.allowedTools.includes('pingone') && session.enabledMcpServers.includes('mcp-pong-gate')
                    : session.allowedTools.includes(t.id);
                return (
                  <button
                    key={t.id}
                    type="button"
                    className="iv-pop-item"
                    role="menuitemcheckbox"
                    aria-checked={on}
                    onClick={() => {
                      const nextOn = !on;
                      if (session.allowedTools.includes(t.id) !== nextOn) {
                        controller.toggleSessionTool(session.id, t.id);
                      }
                      if (t.id === 'pingone' && session.enabledMcpServers.includes('mcp-pong-gate') !== nextOn) {
                        controller.toggleSessionMcpServer(session.id, 'mcp-pong-gate');
                      }
                    }}
                  >
                    <span className="pop-label">{t.label}</span>
                    <span className="pop-right">
                      <span className={on ? 'iv-switch on' : 'iv-switch'} aria-hidden="true" />
                    </span>
                  </button>
                );
              })}

              {customMcpServers.length > 0 && (
                <>
                  <div className="iv-pop-sep" />
                  {customMcpServers.map((s) => {
                    const on = isMcpServerEnabledOnSession(session, s);
                    const allowedInMode = on || canEnableMcpOnSession(session, s);
                    return (
                      <button
                        key={s.id}
                        type="button"
                        className="iv-pop-item"
                        role="menuitemcheckbox"
                        aria-checked={on}
                        disabled={!allowedInMode}
                        title={allowedInMode ? s.endpointOrCommand : 'Enable Gate in Settings → Connectors for gated mode'}
                        onClick={() => {
                          if (!on) return controller.toggleSessionMcpServer(session.id, s.id);
                          for (const key of new Set([s.id, s.name])) {
                            if (session.enabledMcpServers.includes(key)) controller.toggleSessionMcpServer(session.id, key);
                          }
                        }}
                      >
                        <span className="pop-label">{s.name}</span>
                        <span className="pop-right">
                          {!allowedInMode ? (
                            <span className="iv-pop-note">Gate req</span>
                          ) : (
                            <span className={on ? 'iv-switch on' : 'iv-switch'} aria-hidden="true" />
                          )}
                        </span>
                      </button>
                    );
                  })}
                </>
              )}

              {onOpenSettings && (
                <>
                  <div className="iv-pop-sep" />
                  <button
                    type="button"
                    className="iv-pop-item"
                    role="menuitem"
                    onClick={() => {
                      closePopover(false);
                      onOpenSettings('mcp');
                    }}
                  >
                    <span className="pop-label">Connectors…</span>
                  </button>
                </>
              )}
            </>
          )}
        </PixelGridPopover>
      </div>
    </VoiceBeam>
  );
}
