// Web Worker running open-source ONNX speech-to-text locally:
// - Cohere Transcribe 2.0 Nano via direct onnxruntime-web 3-graph FastConformer + cached GQA decoder
// - Moonshine v2/v1 and Whisper via transformers.js
// Installed models load from /models/ with remote fetches disabled; others download into browser cache.
import { env, pipeline, type AutomaticSpeechRecognitionPipeline, type ProgressInfo } from '@huggingface/transformers';
import {
  LOCAL_MODELS_BASE_PATH,
  checkLocalModelInstalled,
  getLocalVoiceModel,
  padAudioToFrameMultiple,
  type SttWorkerRequest,
  type SttWorkerResponse,
} from '../lib/localSttClient';
import {
  configureCohereOrtWasm,
  loadCohereTranscribeSession,
  type CohereTranscribeSession,
} from '../lib/cohereTranscribeOnnx';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: SttWorkerResponse) => scope.postMessage(message);
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

const LOCAL_ORT_WASM_PATHS = {
  mjs: '/ort/ort-wasm-simd-threaded.asyncify.mjs',
  wasm: '/ort/ort-wasm-simd-threaded.asyncify.wasm',
} as const;

env.allowLocalModels = true;
env.localModelPath = LOCAL_MODELS_BASE_PATH;
env.useBrowserCache = true;
if (env.backends.onnx.wasm) {
  env.backends.onnx.wasm.wasmPaths = LOCAL_ORT_WASM_PATHS;
}
configureCohereOrtWasm(LOCAL_ORT_WASM_PATHS);

const COHERE_PARTIAL_WINDOW_SAMPLES = 16000 * 10; // Bound live partials to last 10 s for responsive dictation
const COHERE_PARTIAL_MAX_TOKENS = 128;

let activeAsr: AutomaticSpeechRecognitionPipeline | null = null;
let activeCohere: CohereTranscribeSession | null = null;
let loadAbort: AbortController | null = null;
let partialAbort: AbortController | null = null;
let finalAbort: AbortController | null = null;
let loadSeq = 0;
let queue: Promise<void> = Promise.resolve();

async function disposeActiveModels(): Promise<void> {
  const prevAsr = activeAsr;
  const prevCohere = activeCohere;
  activeAsr = null;
  activeCohere = null;
  await Promise.allSettled([
    prevAsr ? prevAsr.dispose() : Promise.resolve(),
    prevCohere ? prevCohere.dispose() : Promise.resolve(),
  ]);
}

async function loadModel(
  modelId: Extract<SttWorkerRequest, { type: 'init' }>['modelId'],
  seq: number,
  signal: AbortSignal,
) {
  if (seq !== loadSeq || signal.aborted) return;
  const spec = getLocalVoiceModel(modelId);
  const local = await checkLocalModelInstalled(modelId);
  if (seq !== loadSeq || signal.aborted) return;

  await disposeActiveModels();
  if (seq !== loadSeq || signal.aborted) return;

  if (spec.family === 'cohere') {
    const session = await loadCohereTranscribeSession({
      modelId,
      local,
      localBasePath: spec.localBasePath,
      signal,
      onProgress: (progress, file) => {
        if (seq !== loadSeq || signal.aborted) return;
        post({ type: 'progress', modelId, local, progress, ...(local ? {} : { file }) });
      },
    });
    if (seq !== loadSeq || signal.aborted) {
      await session.dispose().catch(() => undefined);
      return;
    }
    activeCohere = session;
    post({ type: 'ready', modelId, local });
    return;
  }

  env.allowRemoteModels = !local;
  const onProgress = (info: ProgressInfo) => {
    if (seq !== loadSeq || signal.aborted) return;
    if (info.status === 'progress_total') {
      post({ type: 'progress', modelId, local, progress: info.progress });
    } else if (info.status === 'progress' && !local) {
      post({ type: 'progress', modelId, local, progress: info.progress, file: info.file });
    }
  };
  const asr = (await pipeline('automatic-speech-recognition', modelId, {
    dtype: {
      encoder_model: 'q8',
      decoder_model_merged: 'q8',
    }, // the *_quantized.onnx files install-voice-model.mjs downloads
    device: 'wasm',
    local_files_only: local,
    progress_callback: onProgress,
  })) as AutomaticSpeechRecognitionPipeline;
  if (seq !== loadSeq || signal.aborted) {
    await asr.dispose().catch(() => undefined);
    return;
  }
  activeAsr = asr;
  post({ type: 'ready', modelId, local });
}

async function transcribe(request: Extract<SttWorkerRequest, { type: 'transcribe' }>, signal?: AbortSignal) {
  if (!activeCohere && !activeAsr) {
    post({ type: 'error', requestId: request.requestId, message: 'Voice model not initialised' });
    return;
  }
  if (signal?.aborted) {
    post({ type: request.final ? 'final' : 'partial', requestId: request.requestId, text: '' });
    return;
  }
  try {
    let text = '';
    if (activeCohere) {
      const windowed = !request.final && request.audio.length > COHERE_PARTIAL_WINDOW_SAMPLES;
      const audio = windowed
        ? request.audio.subarray(request.audio.length - COHERE_PARTIAL_WINDOW_SAMPLES)
        : request.audio;
      text = await activeCohere.transcribe(audio, {
        language: 'auto',
        mode: 'clean',
        maxTokens: request.final ? undefined : COHERE_PARTIAL_MAX_TOKENS,
        signal,
      });
      if (windowed && text) {
        text = `… ${text}`;
      }
    } else if (activeAsr) {
      const padded = padAudioToFrameMultiple(request.audio);
      const output = await activeAsr(padded);
      text = (Array.isArray(output) ? output.map((o) => o.text).join(' ') : output.text).trim();
    }
    post({ type: request.final ? 'final' : 'partial', requestId: request.requestId, text });
  } catch (error) {
    post({ type: 'error', requestId: request.requestId, message: errorMessage(error) });
  }
}

scope.onmessage = (event: MessageEvent<SttWorkerRequest>) => {
  const message = event.data;
  switch (message.type) {
    case 'init': {
      loadAbort?.abort();
      partialAbort?.abort();
      finalAbort?.abort();
      partialAbort = null;
      finalAbort = null;
      const abort = new AbortController();
      loadAbort = abort;
      const seq = ++loadSeq;
      queue = queue.then(() =>
        loadModel(message.modelId, seq, abort.signal).catch((error: unknown) => {
          if (seq === loadSeq && !abort.signal.aborted) {
            post({ type: 'error', message: errorMessage(error) });
          }
        }),
      );
      break;
    }
    case 'transcribe': {
      if (message.final) {
        // Preempt any in-flight partial decode so final dictation starts on the next macrotask yield
        partialAbort?.abort();
        partialAbort = null;
        const abort = new AbortController();
        finalAbort = abort;
        queue = queue.then(() => transcribe(message, abort.signal));
      } else {
        partialAbort?.abort();
        const abort = new AbortController();
        partialAbort = abort;
        queue = queue.then(() => transcribe(message, abort.signal));
      }
      break;
    }
    case 'cancel': {
      partialAbort?.abort();
      finalAbort?.abort();
      partialAbort = null;
      finalAbort = null;
      break;
    }
    case 'dispose': {
      loadAbort?.abort();
      partialAbort?.abort();
      finalAbort?.abort();
      loadAbort = null;
      partialAbort = null;
      finalAbort = null;
      loadSeq += 1;
      queue = queue.then(() => disposeActiveModels());
      break;
    }
  }
};
