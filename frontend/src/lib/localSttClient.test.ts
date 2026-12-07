import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LOCAL_VOICE_MODEL_ID,
  LOCAL_VOICE_MODELS,
  checkLocalModelInstalled,
  createSttController,
  getLocalVoiceModel,
  padAudioToFrameMultiple,
  type SttWorkerPort,
  type SttWorkerRequest,
} from './localSttClient';

function fakePort() {
  const sent: { message: SttWorkerRequest; transfer: Transferable[] }[] = [];
  const port: SttWorkerPort & { terminated: boolean } = {
    terminated: false,
    postMessage(message, transfer) {
      sent.push({ message, transfer });
    },
    terminate() {
      this.terminated = true;
    },
  };
  return { port, sent };
}

const jsonResponse = (body: unknown, ok = true) =>
  ({ ok, json: async () => body }) as unknown as Response;

describe('LOCAL_VOICE_MODELS', () => {
  it('lists the six open-source models with Cohere Transcribe 2.0 Nano as default', () => {
    expect(LOCAL_VOICE_MODELS.map((m) => m.id)).toEqual([
      'melser/cohere-transcribe-2.0-nano-onnx',
      'Workmind/moonshine-streaming-small-ONNX',
      'onnx-community/moonshine-base-ONNX',
      'onnx-community/moonshine-tiny-ONNX',
      'onnx-community/whisper-tiny.en',
      'onnx-community/whisper-base.en',
    ]);
    expect(DEFAULT_LOCAL_VOICE_MODEL_ID).toBe('melser/cohere-transcribe-2.0-nano-onnx');
    expect(getLocalVoiceModel(DEFAULT_LOCAL_VOICE_MODEL_ID)).toMatchObject({
      family: 'cohere',
      license: 'Apache-2.0',
      approxSizeMb: 460,
    });
    for (const m of LOCAL_VOICE_MODELS) {
      expect(['Apache-2.0', 'MIT']).toContain(m.license);
      expect(m.sampleRate).toBe(16000);
      expect(m.localBasePath).toBe(`/models/${m.id}/`);
    }
    expect(getLocalVoiceModel('onnx-community/whisper-base.en').approxSizeMb).toBe(85);
  });

  it('zero-pads PCM audio to a clean 80-sample multiple for Moonshine v2', () => {
    const exact = new Float32Array(160).fill(0.5);
    expect(padAudioToFrameMultiple(exact)).toBe(exact);

    const unaligned = new Float32Array(85).fill(0.25);
    const padded = padAudioToFrameMultiple(unaligned);
    expect(padded.length).toBe(160);
    expect(padded[84]).toBe(0.25);
    expect(padded[85]).toBe(0);
    expect(padded[159]).toBe(0);
  });
});

describe('checkLocalModelInstalled', () => {
  it('probes the installed.json marker', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ modelId: 'onnx-community/whisper-tiny.en' }));
    await expect(checkLocalModelInstalled('onnx-community/whisper-tiny.en', fetchFn)).resolves.toBe(true);
    expect(fetchFn).toHaveBeenCalledWith('/models/onnx-community/whisper-tiny.en/installed.json', {
      cache: 'no-store',
    });
  });

  it('is false for a 404, a network error, an SPA fallback page, or another model marker', async () => {
    const id = 'onnx-community/moonshine-tiny-ONNX' as const;
    await expect(checkLocalModelInstalled(id, async () => jsonResponse({}, false))).resolves.toBe(false);
    await expect(
      checkLocalModelInstalled(id, async () => {
        throw new TypeError('offline');
      }),
    ).resolves.toBe(false);
    const htmlFallback = { ok: true, json: async () => JSON.parse('<!doctype html>') } as unknown as Response;
    await expect(checkLocalModelInstalled(id, async () => htmlFallback)).resolves.toBe(false);
    await expect(
      checkLocalModelInstalled(id, async () => jsonResponse({ modelId: 'onnx-community/whisper-base.en' })),
    ).resolves.toBe(false);
  });
});

describe('createSttController', () => {
  it('initialises, reports download progress, and becomes ready', () => {
    const { port, sent } = fakePort();
    const onStatus = vi.fn();
    const onProgress = vi.fn();
    const stt = createSttController(port, { onStatus, onProgress });
    expect(stt.status).toBe('not-installed');

    stt.init();
    expect(sent[0]!.message).toEqual({ type: 'init', modelId: DEFAULT_LOCAL_VOICE_MODEL_ID });
    expect(stt.status).toBe('loading');

    stt.handleMessage({ type: 'progress', modelId: DEFAULT_LOCAL_VOICE_MODEL_ID, local: false, progress: 42, file: 'onnx/encoder_model_quantized.onnx' });
    expect(stt.status).toBe('downloading');
    expect(stt.progress).toBe(42);
    expect(onProgress).toHaveBeenCalledWith(42, 'onnx/encoder_model_quantized.onnx');

    stt.handleMessage({ type: 'ready', modelId: DEFAULT_LOCAL_VOICE_MODEL_ID, local: false });
    expect(stt.status).toBe('ready');
    expect(stt.progress).toBe(100);
    expect(onStatus.mock.calls.map((c) => c[0])).toEqual(['loading', 'downloading', 'ready']);
  });

  it('stays in loading while reading a locally installed model', () => {
    const { port } = fakePort();
    const stt = createSttController(port);
    stt.init('onnx-community/whisper-tiny.en');
    stt.handleMessage({ type: 'progress', modelId: 'onnx-community/whisper-tiny.en', local: true, progress: 150 });
    expect(stt.status).toBe('loading');
    expect(stt.progress).toBe(100);
  });

  it('sends a transferable copy of the audio and routes transcripts', () => {
    const { port, sent } = fakePort();
    const onTranscript = vi.fn();
    const stt = createSttController(port, { onTranscript });
    const audio = new Float32Array([0.1, 0.2, 0.3]);

    const id = stt.transcribe(audio, true)!;
    const msg = sent[0]!.message as Extract<SttWorkerRequest, { type: 'transcribe' }>;
    expect(msg).toMatchObject({ type: 'transcribe', requestId: id, final: true });
    expect(msg.audio).not.toBe(audio);
    expect(Array.from(msg.audio)).toEqual(Array.from(audio));
    expect(sent[0]!.transfer).toEqual([msg.audio.buffer]);
    expect(audio.length).toBe(3);

    stt.handleMessage({ type: 'final', requestId: id, text: 'build the bank tenant' });
    expect(onTranscript).toHaveBeenCalledWith({ requestId: id, text: 'build the bank tenant', final: true });
  });

  it('skips a partial while another partial is in flight, tracks hasPartialInFlight, supports cancel, and never skips a final', () => {
    const { port, sent } = fakePort();
    const onTranscript = vi.fn();
    const stt = createSttController(port, { onTranscript });
    expect(stt.hasPartialInFlight).toBe(false);
    const first = stt.transcribe(new Float32Array(4), false);
    expect(first).not.toBeNull();
    expect(stt.hasPartialInFlight).toBe(true);
    expect(stt.transcribe(new Float32Array(4), false)).toBeNull();
    expect(stt.transcribe(new Float32Array(4), true)).not.toBeNull();
    expect(sent).toHaveLength(2);

    stt.handleMessage({ type: 'partial', requestId: first!, text: 'build the' });
    expect(stt.hasPartialInFlight).toBe(false);
    expect(onTranscript).toHaveBeenCalledWith({ requestId: first, text: 'build the', final: false });
    expect(stt.transcribe(new Float32Array(4), false)).not.toBeNull();
    expect(stt.hasPartialInFlight).toBe(true);

    stt.cancel();
    expect(stt.hasPartialInFlight).toBe(false);
    expect(sent[sent.length - 1]!.message).toEqual({ type: 'cancel' });
  });

  it('separates load errors from per-request errors', () => {
    const { port } = fakePort();
    const onError = vi.fn();
    const stt = createSttController(port, { onError });
    stt.init();
    stt.handleMessage({ type: 'ready', modelId: DEFAULT_LOCAL_VOICE_MODEL_ID, local: true });
    const partial = stt.transcribe(new Float32Array(4), false)!;

    stt.handleMessage({ type: 'error', requestId: partial, message: 'decode failed' });
    expect(stt.status).toBe('ready');
    expect(onError).toHaveBeenLastCalledWith('decode failed', partial);
    expect(stt.transcribe(new Float32Array(4), false)).not.toBeNull();

    stt.handleMessage({ type: 'error', message: 'model fetch failed' });
    expect(stt.status).toBe('error');
    expect(onError).toHaveBeenLastCalledWith('model fetch failed', undefined);
  });

  it('disposes the worker once and ignores later calls', () => {
    const { port, sent } = fakePort();
    const onTranscript = vi.fn();
    const stt = createSttController(port, { onTranscript });
    stt.dispose();
    stt.dispose();
    expect(sent.map((s) => s.message.type)).toEqual(['dispose']);
    expect(port.terminated).toBe(true);
    expect(stt.transcribe(new Float32Array(4), true)).toBeNull();
    stt.handleMessage({ type: 'final', requestId: 'stt-1', text: 'late' });
    expect(onTranscript).not.toHaveBeenCalled();
  });
});
