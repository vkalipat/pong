// Web Worker running open-source ONNX speech-to-text through transformers.js.
// Installed models load from /models/ with remote fetches disabled; others download into the browser cache.
import { env, pipeline, type AutomaticSpeechRecognitionPipeline, type ProgressInfo } from '@huggingface/transformers';
import {
  LOCAL_MODELS_BASE_PATH,
  checkLocalModelInstalled,
  padAudioToFrameMultiple,
  type SttWorkerRequest,
  type SttWorkerResponse,
} from '../lib/localSttClient';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: SttWorkerResponse) => scope.postMessage(message);
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

env.allowLocalModels = true;
env.localModelPath = LOCAL_MODELS_BASE_PATH;
env.useBrowserCache = true;
if (env.backends.onnx.wasm) {
  env.backends.onnx.wasm.wasmPaths = {
    mjs: '/ort/ort-wasm-simd-threaded.asyncify.mjs',
    wasm: '/ort/ort-wasm-simd-threaded.asyncify.wasm',
  };
}

let activeAsr: AutomaticSpeechRecognitionPipeline | null = null;
let loadSeq = 0;
let queue: Promise<void> = Promise.resolve();

async function loadModel(modelId: Extract<SttWorkerRequest, { type: 'init' }>['modelId'], seq: number) {
  if (seq !== loadSeq) return;
  const local = await checkLocalModelInstalled(modelId);
  if (seq !== loadSeq) return;
  env.allowRemoteModels = !local;
  const onProgress = (info: ProgressInfo) => {
    if (seq !== loadSeq) return;
    if (info.status === 'progress_total') {
      post({ type: 'progress', modelId, local, progress: info.progress });
    } else if (info.status === 'progress' && !local) {
      post({ type: 'progress', modelId, local, progress: info.progress, file: info.file });
    }
  };
  const previous = activeAsr;
  activeAsr = null;
  if (previous) {
    await previous.dispose().catch(() => undefined);
  }
  const asr = (await pipeline('automatic-speech-recognition', modelId, {
    dtype: {
      encoder_model: 'q8',
      decoder_model_merged: 'q8',
    }, // the *_quantized.onnx files install-voice-model.mjs downloads
    device: 'wasm',
    local_files_only: local,
    progress_callback: onProgress,
  })) as AutomaticSpeechRecognitionPipeline;
  if (seq !== loadSeq) {
    await asr.dispose().catch(() => undefined);
    return;
  }
  activeAsr = asr;
  post({ type: 'ready', modelId, local });
}

async function transcribe(request: Extract<SttWorkerRequest, { type: 'transcribe' }>) {
  if (!activeAsr) {
    post({ type: 'error', requestId: request.requestId, message: 'Voice model not initialised' });
    return;
  }
  try {
    const padded = padAudioToFrameMultiple(request.audio);
    const output = await activeAsr(padded);
    const text = (Array.isArray(output) ? output.map((o) => o.text).join(' ') : output.text).trim();
    post({ type: request.final ? 'final' : 'partial', requestId: request.requestId, text });
  } catch (error) {
    post({ type: 'error', requestId: request.requestId, message: errorMessage(error) });
  }
}

scope.onmessage = (event: MessageEvent<SttWorkerRequest>) => {
  const message = event.data;
  switch (message.type) {
    case 'init': {
      const seq = ++loadSeq;
      queue = queue.then(() => loadModel(message.modelId, seq).catch((error: unknown) => {
        if (seq === loadSeq) post({ type: 'error', message: errorMessage(error) });
      }));
      break;
    }
    case 'transcribe':
      queue = queue.then(() => transcribe(message));
      break;
    case 'dispose': {
      loadSeq += 1;
      queue = queue.then(async () => {
        const current = activeAsr;
        activeAsr = null;
        if (current) await current.dispose().catch(() => undefined);
      });
      break;
    }
  }
};
