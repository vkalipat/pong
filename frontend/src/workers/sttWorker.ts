// Web Worker running open-source ONNX speech-to-text through transformers.js.
// Installed models load from /models/ with remote fetches disabled; others download into the browser cache.
import { env, pipeline, type AutomaticSpeechRecognitionPipeline, type ProgressInfo } from '@huggingface/transformers';
import {
  LOCAL_MODELS_BASE_PATH,
  checkLocalModelInstalled,
  type SttWorkerRequest,
  type SttWorkerResponse,
} from '../lib/localSttClient';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: SttWorkerResponse) => scope.postMessage(message);
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

env.allowLocalModels = true;
env.localModelPath = LOCAL_MODELS_BASE_PATH;
env.useBrowserCache = true;

let transcriber: Promise<AutomaticSpeechRecognitionPipeline> | null = null;
let queue: Promise<void> = Promise.resolve();

async function load(modelId: Extract<SttWorkerRequest, { type: 'init' }>['modelId']) {
  const local = await checkLocalModelInstalled(modelId);
  env.allowRemoteModels = !local;
  const onProgress = (info: ProgressInfo) => {
    if (info.status === 'progress_total') {
      post({ type: 'progress', modelId, local, progress: info.progress });
    } else if (info.status === 'progress' && !local) {
      post({ type: 'progress', modelId, local, progress: info.progress, file: info.file });
    }
  };
  const asr = (await pipeline('automatic-speech-recognition', modelId, {
    dtype: 'q8', // the *_quantized.onnx files install-voice-model.mjs downloads
    device: 'wasm',
    local_files_only: local,
    progress_callback: onProgress,
  })) as AutomaticSpeechRecognitionPipeline;
  post({ type: 'ready', modelId, local });
  return asr;
}

async function transcribe(request: Extract<SttWorkerRequest, { type: 'transcribe' }>) {
  if (!transcriber) {
    post({ type: 'error', requestId: request.requestId, message: 'Voice model not initialised' });
    return;
  }
  try {
    const asr = await transcriber;
    const output = await asr(request.audio);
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
      const previous = transcriber;
      transcriber = load(message.modelId);
      transcriber.catch((error: unknown) => post({ type: 'error', message: errorMessage(error) }));
      void previous?.then((asr) => asr.dispose()).catch(() => undefined);
      break;
    }
    case 'transcribe':
      // The ONNX session is not re-entrant, so requests run one at a time in arrival order.
      queue = queue.then(() => transcribe(message));
      break;
    case 'dispose': {
      const current = transcriber;
      transcriber = null;
      void current?.then((asr) => asr.dispose()).catch(() => undefined);
      break;
    }
  }
};
