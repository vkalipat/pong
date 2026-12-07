// Local open-source speech-to-text: model catalog, worker message protocol, and a typed client.
import type { LocalVoiceModelId, LocalVoiceModelSpec, VoiceModelInstallStatus } from '../types/pong';

export const LOCAL_MODELS_BASE_PATH = '/models/';
export const MOONSHINE_FRAME_SAMPLES = 80; // 5 ms @ 16 kHz required by Moonshine v2 frontend

export const LOCAL_VOICE_MODELS: readonly LocalVoiceModelSpec[] = [
  {
    id: 'melser/cohere-transcribe-2.0-nano-onnx',
    label: 'Cohere Transcribe 2.0 Nano',
    family: 'cohere',
    approxSizeMb: 460,
    sampleRate: 16000,
    localBasePath: `${LOCAL_MODELS_BASE_PATH}melser/cohere-transcribe-2.0-nano-onnx/`,
    description: 'Default. Cohere Labs 450M FastConformer + GQA decoder (4-bit ONNX, 14 languages + auto-detect).',
    license: 'Apache-2.0',
  },
  {
    id: 'Workmind/moonshine-streaming-small-ONNX',
    label: 'Moonshine v2 Small',
    family: 'moonshine',
    approxSizeMb: 162,
    sampleRate: 16000,
    localBasePath: `${LOCAL_MODELS_BASE_PATH}Workmind/moonshine-streaming-small-ONNX/`,
    description: 'Compact Moonshine v2 architecture (123M, ~7.8% WER) for fast on-device English.',
    license: 'MIT',
  },
  {
    id: 'onnx-community/moonshine-base-ONNX',
    label: 'Moonshine v1 Base',
    family: 'moonshine',
    approxSizeMb: 70,
    sampleRate: 16000,
    localBasePath: `${LOCAL_MODELS_BASE_PATH}onnx-community/moonshine-base-ONNX/`,
    description: 'Compact Moonshine v1 base model for lower memory footprints.',
    license: 'MIT',
  },
  {
    id: 'onnx-community/moonshine-tiny-ONNX',
    label: 'Moonshine v1 Tiny',
    family: 'moonshine',
    approxSizeMb: 31,
    sampleRate: 16000,
    localBasePath: `${LOCAL_MODELS_BASE_PATH}onnx-community/moonshine-tiny-ONNX/`,
    description: 'Smallest Moonshine v1 footprint for constrained devices.',
    license: 'MIT',
  },
  {
    id: 'onnx-community/whisper-tiny.en',
    label: 'Whisper Tiny (English)',
    family: 'whisper',
    approxSizeMb: 45,
    sampleRate: 16000,
    localBasePath: `${LOCAL_MODELS_BASE_PATH}onnx-community/whisper-tiny.en/`,
    description: 'OpenAI Whisper tiny, English only.',
    license: 'MIT',
  },
  {
    id: 'onnx-community/whisper-base.en',
    label: 'Whisper Base (English)',
    family: 'whisper',
    approxSizeMb: 85,
    sampleRate: 16000,
    localBasePath: `${LOCAL_MODELS_BASE_PATH}onnx-community/whisper-base.en/`,
    description: 'OpenAI Whisper base, English only.',
    license: 'MIT',
  },
];

export const DEFAULT_LOCAL_VOICE_MODEL_ID: LocalVoiceModelId = 'melser/cohere-transcribe-2.0-nano-onnx';

/** Zero-pads 16 kHz PCM audio to a clean multiple of `frameSamples` (80 = 5 ms for Moonshine v2). */
export function padAudioToFrameMultiple(audio: Float32Array, frameSamples = MOONSHINE_FRAME_SAMPLES): Float32Array {
  if (audio.length === 0 || frameSamples <= 1) return audio;
  const rem = audio.length % frameSamples;
  if (rem === 0) return audio;
  const padded = new Float32Array(audio.length + (frameSamples - rem));
  padded.set(audio);
  return padded;
}

export function getLocalVoiceModel(modelId: LocalVoiceModelId): LocalVoiceModelSpec {
  return LOCAL_VOICE_MODELS.find((m) => m.id === modelId) ?? LOCAL_VOICE_MODELS[0]!;
}

/**
 * True when `npm run install:voice-model` wrote `/models/<modelId>/installed.json`.
 * The marker's `modelId` must match, because the Vite dev server answers unknown paths with index.html and status 200.
 */
export async function checkLocalModelInstalled(
  modelId: LocalVoiceModelId,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const res = await fetchFn(`${LOCAL_MODELS_BASE_PATH}${modelId}/installed.json`, { cache: 'no-store' });
    if (!res.ok) return false;
    const marker: unknown = await res.json();
    return typeof marker === 'object' && marker !== null && (marker as { modelId?: unknown }).modelId === modelId;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Worker protocol
// ---------------------------------------------------------------------------

export type SttWorkerRequest =
  | { readonly type: 'init'; readonly modelId: LocalVoiceModelId }
  /** `audio` is 16 kHz mono PCM. `final: false` asks for a live partial transcript. */
  | { readonly type: 'transcribe'; readonly requestId: string; readonly audio: Float32Array; readonly final: boolean }
  /** Cancels any in-flight partial or final transcription without unloading the model. */
  | { readonly type: 'cancel' }
  | { readonly type: 'dispose' };

export type SttWorkerResponse =
  | {
      readonly type: 'progress';
      readonly modelId: LocalVoiceModelId;
      /** True when loading from `/models/`, false when downloading to the browser cache. */
      readonly local: boolean;
      readonly progress: number; // 0..100
      readonly file?: string;
    }
  | { readonly type: 'ready'; readonly modelId: LocalVoiceModelId; readonly local: boolean }
  | { readonly type: 'partial'; readonly requestId: string; readonly text: string }
  | { readonly type: 'final'; readonly requestId: string; readonly text: string }
  | { readonly type: 'error'; readonly message: string; readonly requestId?: string };

export interface SttTranscript {
  readonly requestId: string;
  readonly text: string;
  readonly final: boolean;
}

export interface SttCallbacks {
  readonly onStatus?: (status: VoiceModelInstallStatus) => void;
  readonly onProgress?: (progress: number, file?: string) => void;
  readonly onTranscript?: (transcript: SttTranscript) => void;
  readonly onError?: (message: string, requestId?: string) => void;
}

/** The part of `Worker` the controller needs; tests pass a fake. */
export interface SttWorkerPort {
  postMessage(message: SttWorkerRequest, transfer: Transferable[]): void;
  terminate(): void;
}

export interface SttController {
  readonly status: VoiceModelInstallStatus;
  readonly progress: number;
  readonly hasPartialInFlight: boolean;
  init(modelId?: LocalVoiceModelId): void;
  /**
   * Sends a copy of `audio` to the worker and returns its request id. A partial request is skipped
   * (returns null) while another partial is still running, so live transcripts never queue up.
   */
  transcribe(audio: Float32Array, final: boolean): string | null;
  /** Signals the worker to abort any in-flight transcription without unloading weights. */
  cancel(): void;
  handleMessage(message: SttWorkerResponse): void;
  dispose(): void;
}

export function createSttController(port: SttWorkerPort, callbacks: SttCallbacks = {}): SttController {
  let status: VoiceModelInstallStatus = 'not-installed';
  let progress = 0;
  let partialInFlight: string | null = null;
  let nextId = 0;
  let disposed = false;

  const setStatus = (next: VoiceModelInstallStatus) => {
    if (next === status) return;
    status = next;
    callbacks.onStatus?.(next);
  };

  return {
    get status() {
      return status;
    },
    get progress() {
      return progress;
    },
    get hasPartialInFlight() {
      return partialInFlight !== null;
    },
    init(modelId = DEFAULT_LOCAL_VOICE_MODEL_ID) {
      if (disposed) return;
      progress = 0;
      partialInFlight = null;
      setStatus('loading');
      port.postMessage({ type: 'init', modelId }, []);
    },
    transcribe(audio, final) {
      if (disposed || (!final && partialInFlight !== null)) return null;
      const requestId = `stt-${++nextId}`;
      if (!final) partialInFlight = requestId;
      const copy = audio.slice();
      port.postMessage({ type: 'transcribe', requestId, audio: copy, final }, [copy.buffer]);
      return requestId;
    },
    cancel() {
      if (disposed) return;
      partialInFlight = null;
      port.postMessage({ type: 'cancel' }, []);
    },
    handleMessage(message) {
      if (disposed) return;
      switch (message.type) {
        case 'progress':
          progress = Math.max(0, Math.min(100, message.progress));
          setStatus(message.local ? 'loading' : 'downloading');
          callbacks.onProgress?.(progress, message.file);
          break;
        case 'ready':
          progress = 100;
          setStatus('ready');
          break;
        case 'partial':
        case 'final':
          if (message.requestId === partialInFlight) partialInFlight = null;
          callbacks.onTranscript?.({ requestId: message.requestId, text: message.text, final: message.type === 'final' });
          break;
        case 'error':
          if (message.requestId === partialInFlight) partialInFlight = null;
          // A failed transcription leaves a loaded model usable; only load failures change status.
          if (message.requestId === undefined) setStatus('error');
          callbacks.onError?.(message.message, message.requestId);
          break;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      port.postMessage({ type: 'dispose' }, []);
      port.terminate();
    },
  };
}

/** Starts the STT Web Worker and wires it to a controller. Browser only. */
export function createLocalSttClient(callbacks: SttCallbacks = {}): SttController {
  const worker = new Worker(new URL('../workers/sttWorker.ts', import.meta.url), { type: 'module' });
  const controller = createSttController(worker, callbacks);
  worker.onmessage = (event: MessageEvent<SttWorkerResponse>) => controller.handleMessage(event.data);
  worker.onerror = (event) => controller.handleMessage({ type: 'error', message: event.message || 'STT worker crashed' });
  return controller;
}
