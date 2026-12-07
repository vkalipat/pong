// Pong CommandComposer powered by voice-glow, thinking-orbs, 4px PixelGridPopover menus,
// inline ReasoningEffortControl (with Force Touch haptics), real workspace file attachments,
// dynamic provider model switching, permission mode picker, and local Cohere Transcribe 2.0 Nano voice STT.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { VoiceBeam, useMicrophone, type VoiceBeamMotion } from 'voice-glow';
import { ThinkingOrb } from 'thinking-orbs';
import { PixelGridPopover } from './PixelGridPopover';
import { ReasoningEffortControl } from './ReasoningEffortControl';
import { usePong } from '../../lib/pongController';
import { permissionModesForProvider, shortModelLabel, THINKING_EFFORTS } from '../../lib/pongCatalog';
import {
  checkLocalModelInstalled,
  createLocalSttClient,
  LOCAL_VOICE_MODELS,
  type SttController,
} from '../../lib/localSttClient';
import { VoiceAudioCapture } from '../../lib/voiceEngine';
import type { WorkspaceFileEntry } from '../../types/pong';
import type { SettingsTabId } from '../modals';

type PopoverId = 'attach' | 'model' | 'effort' | 'mode';

const MIN_FINAL_SAMPLES = 16000 * 0.3;
const PARTIAL_INTERVAL_MS = 1500;

const joinText = (a: string, b: string) => [a.trim(), b.trim()].filter(Boolean).join(' ');

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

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
  attach: 'Attach workspace file',
  model: 'Model',
  effort: 'Reasoning effort',
  mode: 'Permission mode',
};

export interface CommandComposerProps {
  readonly onOpenSettings?: (tab?: SettingsTabId) => void;
  readonly modalOpen?: boolean;
  readonly hidden?: boolean;
}

export function CommandComposer({ onOpenSettings, modalOpen = false, hidden = false }: CommandComposerProps) {
  const { controller, vm } = usePong();
  const { composer } = vm;
  const session = vm.activeSession;
  const isRunning = Boolean(session && vm.activeRuns[session.id]);
  const status = composer.voiceStatus;
  const listening = status === 'listening';
  const transcribing = status === 'transcribing';
  const voiceBusy = listening || transcribing;

  const mic = useMicrophone({
    constraints: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  const [open, setOpen] = useState<{ id: PopoverId; anchor: HTMLElement } | null>(null);
  const [engaged, setEngaged] = useState(false);
  const [workspaceFiles, setWorkspaceFiles] = useState<readonly WorkspaceFileEntry[]>([]);

  const micBtnRef = useRef<HTMLButtonElement>(null);
  const captureRef = useRef<VoiceAudioCapture | null>(null);
  const sttRef = useRef<SttController | null>(null);
  const pendingFinalRef = useRef<string | null>(null);
  const partialReqIdsRef = useRef<Set<string>>(new Set());
  const tokenRef = useRef(0);
  const sttGenRef = useRef(0);
  const sessionIdRef = useRef<string | null>(session?.id ?? null);
  sessionIdRef.current = session?.id ?? null;
  const captureSessionIdRef = useRef<string | null>(null);
  const partialTimerRef = useRef<number | undefined>(undefined);
  const activeStreamRef = useRef<MediaStream | null>(null);
  const micPendingRef = useRef<Promise<MediaStream | null> | null>(null);
  const simLevelRef = useRef(0);
  const transcribingRef = useRef(false);
  transcribingRef.current = transcribing;

  const beamMotion = useCallback((): VoiceBeamMotion | null => {
    if (!transcribingRef.current) return null;
    const t = performance.now() * 0.0026;
    return { gather: 1, offset: Math.sin(t) * 0.72, stretch: 0.32, heldLevel: 0.76 };
  }, []);

  // Auto-select an installed offline speech model on startup (skip if dictation is already active)
  useEffect(() => {
    let alive = true;
    const currentId = controller.getSnapshot().composer.voiceModelId;
    void (async () => {
      if (await checkLocalModelInstalled(currentId)) return;
      for (const m of LOCAL_VOICE_MODELS) {
        if (m.id === currentId) continue;
        if (await checkLocalModelInstalled(m.id)) {
          const snap = controller.getSnapshot().composer;
          if (alive && snap.voiceModelId === currentId && snap.voiceStatus === 'idle') {
            controller.updateComposer({ voiceModelId: m.id, voiceModelStatus: 'ready' });
          }
          return;
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [controller]);

  // Load real workspace files when the Attach popover opens (keyed by session ID, never streamed deltas)
  const activeSessionId = session?.id ?? null;
  useEffect(() => {
    if (open?.id !== 'attach' || !activeSessionId) {
      setWorkspaceFiles([]);
      return;
    }
    let alive = true;
    setWorkspaceFiles([]);
    void controller
      .getClient()
      ?.listFiles(activeSessionId)
      .then((res) => {
        if (alive) setWorkspaceFiles(res.files);
      })
      .catch(() => {
        if (alive) setWorkspaceFiles([]);
      });
    return () => {
      alive = false;
    };
  }, [open?.id, activeSessionId, controller]);

  // Restart local STT worker whenever the user selects a different voice model in Settings,
  // deferring disposal while a recording or final transcription is in flight so audio is never lost.
  const activeWorkerModelRef = useRef(composer.voiceModelId);
  useEffect(() => {
    if (activeWorkerModelRef.current === composer.voiceModelId || voiceBusy) return;
    const nextModelId = composer.voiceModelId;
    activeWorkerModelRef.current = nextModelId;
    sttGenRef.current += 1;
    sttRef.current?.dispose();
    sttRef.current = null;
    void checkLocalModelInstalled(nextModelId)
      .then((ok) => {
        if (controller.getSnapshot().composer.voiceModelId !== nextModelId) return;
        controller.updateComposer({
          voiceModelStatus: ok ? 'ready' : 'not-installed',
          voiceModelProgress: ok ? 100 : 0,
        });
      })
      .catch(() => {});
  }, [composer.voiceModelId, voiceBusy, controller]);

  // Stop any live microphone recording if the composer is hidden (e.g. switched to Overview or Terminal)
  useEffect(() => {
    if (!hidden) return;
    if (voiceBusy || micPendingRef.current) {
      tokenRef.current += 1;
      window.clearInterval(partialTimerRef.current);
      partialReqIdsRef.current.clear();
      pendingFinalRef.current = null;
      captureSessionIdRef.current = null;
      sttRef.current?.cancel();
      activeStreamRef.current?.getTracks().forEach((t) => t.stop());
      activeStreamRef.current = null;
      mic.stop();
      void captureRef.current?.dispose();
      captureRef.current = null;
      controller.updateComposer({ voiceStatus: 'idle', liveTranscript: '' });
    }
  }, [hidden, voiceBusy, mic, controller]);

  useEffect(() => {
    if (!transcribing) {
      simLevelRef.current = 0;
      return;
    }
    let raf = 0;
    const tick = (now: number) => {
      simLevelRef.current = 0.56 + 0.24 * Math.sin(now * 0.005);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      simLevelRef.current = 0;
    };
  }, [transcribing]);

  useEffect(() => {
    return () => {
      tokenRef.current += 1;
      window.clearInterval(partialTimerRef.current);
      activeStreamRef.current?.getTracks().forEach((t) => t.stop());
      void captureRef.current?.dispose();
      sttRef.current?.dispose();
    };
  }, []);

  useEffect(() => {
    if (modalOpen) setOpen(null);
  }, [modalOpen]);

  const ensureStt = (): SttController | null => {
    if (sttRef.current) return sttRef.current;
    const gen = ++sttGenRef.current;
    try {
      const stt = createLocalSttClient({
        onStatus: (s) => {
          if (gen === sttGenRef.current) controller.updateComposer({ voiceModelStatus: s });
        },
        onProgress: (p) => {
          if (gen === sttGenRef.current) controller.updateComposer({ voiceModelProgress: Math.round(p) });
        },
        onTranscript: ({ requestId, text, final }) => {
          if (gen !== sttGenRef.current) return;
          if (captureSessionIdRef.current !== sessionIdRef.current) {
            if (final && requestId === pendingFinalRef.current) {
              pendingFinalRef.current = null;
              captureSessionIdRef.current = null;
              controller.updateComposer({ liveTranscript: '', voiceStatus: 'idle' });
            }
            return;
          }
          const c = controller.getSnapshot().composer;
          if (!final) {
            if (!partialReqIdsRef.current.has(requestId)) return;
            partialReqIdsRef.current.delete(requestId);
            if (c.voiceStatus === 'listening') controller.updateComposer({ liveTranscript: text });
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
            window.clearInterval(partialTimerRef.current);
            pendingFinalRef.current = null;
            captureSessionIdRef.current = null;
            mic.stop();
            void captureRef.current?.dispose();
            captureRef.current = null;
            sttRef.current?.dispose();
            sttRef.current = null;
            controller.updateComposer({
              voiceStatus: 'idle',
              liveTranscript: '',
              voiceModelStatus: 'error',
              voiceError: `Local voice model error: ${message}`,
            });
            return;
          }
          if (requestId === pendingFinalRef.current) {
            pendingFinalRef.current = null;
            captureSessionIdRef.current = null;
            controller.updateComposer({ voiceStatus: 'idle', liveTranscript: '', voiceError: `Transcription failed: ${message}` });
          }
        },
      });
      stt.init(controller.getSnapshot().composer.voiceModelId);
      sttRef.current = stt;
      return stt;
    } catch {
      return null;
    }
  };

  const startListening = async () => {
    if (micPendingRef.current || listening || transcribing) return;
    const token = ++tokenRef.current;
    captureSessionIdRef.current = sessionIdRef.current;
    partialReqIdsRef.current.clear();
    window.clearInterval(partialTimerRef.current);
    controller.updateComposer({ voiceStatus: 'listening', liveTranscript: '', voiceError: undefined });

    const req = mic.start();
    micPendingRef.current = req;
    const stream = await req.finally(() => {
      if (micPendingRef.current === req) micPendingRef.current = null;
    });
    if (token !== tokenRef.current) {
      stream?.getTracks().forEach((t) => t.stop());
      return;
    }
    if (!stream) {
      captureSessionIdRef.current = null;
      controller.updateComposer({
        voiceStatus: 'idle',
        liveTranscript: '',
        voiceError: 'Microphone access denied or unavailable.',
      });
      return;
    }
    activeStreamRef.current = stream;

    const capture = new VoiceAudioCapture();
    captureRef.current = capture;
    try {
      await capture.start(stream);
    } catch (err) {
      captureRef.current = null;
      void capture.dispose();
      stream.getTracks().forEach((t) => t.stop());
      activeStreamRef.current = null;
      mic.stop();
      controller.updateComposer({
        voiceStatus: 'idle',
        liveTranscript: '',
        voiceError: err instanceof Error ? err.message : 'Unable to start microphone capture.',
      });
      return;
    }
    if (token !== tokenRef.current) {
      void capture.dispose();
      stream.getTracks().forEach((t) => t.stop());
      mic.stop();
      return;
    }
    ensureStt();
    partialTimerRef.current = window.setInterval(() => {
      const stt = sttRef.current;
      const cap = captureRef.current;
      if (stt?.status === 'ready' && !stt.hasPartialInFlight && cap) {
        const reqId = stt.transcribe(cap.snapshot16k(), false);
        if (reqId !== null) partialReqIdsRef.current.add(reqId);
      }
    }, PARTIAL_INTERVAL_MS);
  };

  const stopListening = async () => {
    const token = ++tokenRef.current;
    window.clearInterval(partialTimerRef.current);
    partialReqIdsRef.current.clear();
    activeStreamRef.current?.getTracks().forEach((t) => t.stop());
    activeStreamRef.current = null;
    mic.stop();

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
  };

  const toggleMic = () => {
    if (transcribing) return;
    if (listening) void stopListening();
    else void startListening();
  };

  const cancelVoiceOrDraft = () => {
    if (voiceBusy) {
      tokenRef.current += 1;
      window.clearInterval(partialTimerRef.current);
      partialReqIdsRef.current.clear();
      pendingFinalRef.current = null;
      captureSessionIdRef.current = null;
      sttRef.current?.cancel();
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
    if (!session || !text || voiceBusy || isRunning) return;
    const attached = composer.attachments.map((a) => (a.path ? `@${a.path}` : a.name));
    const fullPrompt = attached.length > 0 ? `${text}\n\nFiles: ${attached.join(', ')}` : text;
    void controller.sendPrompt(fullPrompt);
  };

  const onInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape' && (voiceBusy || composer.draft || composer.voiceError)) {
      e.preventDefault();
      cancelVoiceOrDraft();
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

  const activeProvider = vm.discovery.providers.find((p) => p.id === (session?.provider ?? vm.state.profile.defaultProvider));
  const modelOptions = activeProvider?.models ?? [];
  const activeModel = modelOptions.find((m) => m.id === session?.model) ?? { id: session?.model ?? 'default', label: session?.model ?? 'Default', contextWindow: 1_000_000 };
  const effortId = session?.thinkingEffort ?? 'medium';
  const effortIndex = Math.max(0, THINKING_EFFORTS.findIndex((e) => e.id === effortId));
  const effortSpec = THINKING_EFFORTS[effortIndex] ?? THINKING_EFFORTS[2]!;
  const availableModes = permissionModesForProvider(session?.provider);
  const modeSpec = availableModes.find((m) => m.id === (session?.permissionMode ?? 'acceptEdits')) ?? availableModes[0]!;

  const inputValue = voiceBusy ? joinText(composer.draft, composer.liveTranscript) : composer.draft;
  const placeholder = !session
    ? 'Create or select an agent to begin…'
    : listening
      ? 'Listening…'
      : transcribing
        ? 'Transcribing locally…'
        : isRunning
          ? 'Agent is working…'
          : `Message ${session.displayTitle || session.name}…`;
  const attachedPaths = new Set(composer.attachments.map((a) => a.path || a.name));
  const canSend = Boolean(session) && !voiceBusy && !isRunning && composer.draft.trim().length > 0;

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
      active={voiceBusy || engaged}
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
      onFocusCapture={() => setEngaged(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setEngaged(false);
      }}
    >
      <div className="iv-composer">
        {composer.attachments.length > 0 && (
          <div className="iv-attachments">
            {composer.attachments.map((a) => (
              <span key={a.id} className="iv-attachment">
                <span className="iv-att-name">{a.path || a.name}</span>
                <button
                  className="iv-att-remove"
                  type="button"
                  aria-label={`Remove ${a.name}`}
                  onClick={() => controller.removeAttachment(a.id)}
                >
                  <CloseIcon size={11} />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="iv-input-area">
          {voiceBusy && (
            <span className="iv-input-orb" aria-hidden="true">
              <ThinkingOrb
                state={listening ? 'listening' : 'working'}
                speed={listening ? 1.2 : 1.35}
                dots={7}
                size={20}
                theme="dark"
              />
            </span>
          )}
          <input
            className="iv-input"
            type="text"
            aria-label="Message to active agent"
            placeholder={placeholder}
            value={inputValue}
            disabled={!session}
            readOnly={voiceBusy}
            onChange={(e) => controller.updateComposer({ draft: e.target.value })}
            onKeyDown={onInputKeyDown}
          />
        </div>

        {composer.voiceError && (
          <div className="iv-hint is-error" role="status">
            {composer.voiceError}
          </div>
        )}

        <div className="iv-controls">
          <div className="iv-left">
            <button
              className="iv-round iv-plus"
              type="button"
              aria-label="Attach workspace file"
              aria-expanded={open?.id === 'attach'}
              aria-haspopup="menu"
              disabled={!session}
              onClick={togglePopover('attach')}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>

            <button
              className="iv-link-btn"
              type="button"
              aria-label="Model"
              aria-expanded={open?.id === 'model'}
              aria-haspopup="menu"
              disabled={!session || modelOptions.length === 0}
              onClick={togglePopover('model')}
            >
              <span>{shortModelLabel(activeModel.label)}</span>
              <ChevronIcon />
            </button>

            <button
              className="iv-link-btn"
              type="button"
              aria-label={`Reasoning effort: ${effortSpec.label}`}
              aria-expanded={open?.id === 'effort'}
              aria-haspopup="dialog"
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
              aria-label={`Permission mode: ${modeSpec.shortLabel}`}
              aria-expanded={open?.id === 'mode'}
              aria-haspopup="menu"
              disabled={!session || isRunning}
              title={isRunning ? 'Permission mode applies at the start of a turn' : modeSpec.description}
              onClick={togglePopover('mode')}
            >
              <span>{modeSpec.shortLabel}</span>
              <ChevronIcon />
            </button>
          </div>

          <div className="iv-right">
            {isRunning && (
              <button
                className="iv-round iv-stop-btn"
                type="button"
                aria-label="Stop running agent"
                title="Stop agent"
                onClick={() => void controller.cancelSession(session?.id)}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <rect x="5" y="5" width="14" height="14" rx="2.5" />
                </svg>
              </button>
            )}

            {voiceBusy && (
              <button className="iv-round iv-voice-btn" type="button" aria-label="Cancel voice input" onClick={cancelVoiceOrDraft}>
                <CloseIcon size={15} />
              </button>
            )}

            {canSend ? (
              <button className="iv-send" type="button" aria-label="Send message" onClick={send}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 19V5" />
                  <path d="m5 12 7-7 7 7" />
                </svg>
              </button>
            ) : (
              <button
                ref={micBtnRef}
                className={voiceBusy ? 'iv-round iv-voice-btn is-live' : 'iv-round iv-voice-btn'}
                type="button"
                aria-label={listening ? 'Stop voice input' : 'Start local voice input'}
                aria-pressed={voiceBusy}
                disabled={!session || transcribing}
                onClick={toggleMic}
              >
                {voiceBusy ? (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <rect x="6" y="6" width="12" height="12" rx="2" />
                  </svg>
                ) : (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M4 10v4" />
                    <path d="M8 7v10" />
                    <path d="M12 4v16" />
                    <path d="M16 7v10" />
                    <path d="M20 10v4" />
                  </svg>
                )}
              </button>
            )}
          </div>
        </div>

        <PixelGridPopover
          open={open !== null}
          anchor={open?.anchor ?? null}
          label={open ? POPOVER_LABELS[open.id] : ''}
          role={open?.id === 'effort' ? 'dialog' : 'menu'}
          className={open?.id === 'effort' ? 'iv-pop iv-pop-effort' : 'iv-pop'}
          onClose={closePopover}
        >
          {open?.id === 'attach' && (
            <>
              {workspaceFiles.length === 0 ? (
                <div className="empty-note" style={{ padding: '8px 10px' }}>No workspace files found</div>
              ) : (
                workspaceFiles.slice(0, 12).map((f) => {
                  const added = attachedPaths.has(f.path);
                  return (
                    <button
                      key={f.path}
                      className="iv-pop-item"
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        if (!added) {
                          controller.addAttachment({
                            id: `ws-${f.path}`,
                            name: f.path.split('/').pop() || f.path,
                            path: f.path,
                            sizeLabel: formatBytes(f.size),
                          });
                        }
                        closePopover(false);
                      }}
                    >
                      <span className="pop-label mono">{f.path}</span>
                      <span className="pop-right">{added ? <CheckIcon /> : null}</span>
                    </button>
                  );
                })
              )}
            </>
          )}

          {open?.id === 'model' &&
            session &&
            modelOptions.map((m) => (
              <button
                key={m.id}
                className="iv-pop-item"
                type="button"
                role="menuitemradio"
                aria-checked={session.model === m.id}
                onClick={() => {
                  void controller.updateSession(session.id, { model: m.id }).catch(() => {});
                  closePopover(true);
                }}
              >
                <span className="pop-label">{m.label}</span>
                <span className="pop-right">{session.model === m.id ? <CheckIcon /> : null}</span>
              </button>
            ))}

          {open?.id === 'effort' && <ReasoningEffortControl compact />}

          {open?.id === 'mode' && session && (
            <>
              {availableModes.map((m) => (
                <button
                  key={m.id}
                  className="iv-pop-item"
                  type="button"
                  role="menuitemradio"
                  aria-checked={session.permissionMode === m.id}
                  title={m.description}
                  onClick={() => {
                    void controller.updateSession(session.id, { permissionMode: m.id }).catch(() => {});
                    closePopover(true);
                  }}
                >
                  <span className="pop-label">{m.label}</span>
                  <span className="pop-right">{session.permissionMode === m.id ? <CheckIcon /> : null}</span>
                </button>
              ))}
              {onOpenSettings && (
                <>
                  <div className="iv-pop-sep" />
                  <button
                    className="iv-pop-item"
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      closePopover(false);
                      onOpenSettings('mcp');
                    }}
                  >
                    <span className="pop-label">Manage MCP servers…</span>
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
