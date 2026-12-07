import * as ort from 'onnxruntime-web/webgpu';
import { describe, expect, it, vi } from 'vitest';
import {
  COHERE_NANO_FILES,
  COHERE_NANO_PINNED_FILES,
  COHERE_NANO_REVISION,
  COHERE_TRANSCRIBE_NANO_ID,
  computeCohereMelFeatures,
  createCohereTranscribeSessionFromSessions,
  decodeCohereTokens,
  fetchModelBytes,
  fft512,
  joinChunkTranscripts,
  parseCohereTokenizer,
  splitAudioIntoChunks,
  type CohereInferenceSessionLike,
  type CohereManifest,
} from './cohereTranscribeOnnx';

function makeSyntheticFrontend(): Float32Array {
  const winLen = 400;
  const melBins = 128;
  const halfFft = 257;
  const buf = new Float32Array(winLen + melBins * halfFft);
  for (let k = 0; k < winLen; k += 1) {
    buf[k] = 0.5 * (1 - Math.cos((2 * Math.PI * k) / winLen));
  }
  for (let m = 0; m < melBins; m += 1) {
    const bin = Math.min(halfFft - 1, Math.floor((m * (halfFft - 1)) / (melBins - 1)));
    buf[winLen + m * halfFft + bin] = 1;
  }
  return buf;
}

function makeTestTokenizer() {
  return parseCohereTokenizer({
    model: {
      vocab: {
        '<|endoftext|>': 3,
        '<|en|>': 62,
        '\u2581Hello': 100,
        ',': 101,
        '\u2581caf': 102,
        '<0xC3>': 103,
        '<0xA9>': 104,
        '\u25815': 105,
        '<0xE2>': 106,
        '<0x82>': 107,
        '<0xAC>': 108,
        '\u2581world': 109,
      },
    },
    added_tokens: [
      { id: 3, content: '<|endoftext|>', special: true },
      { id: 62, content: '<|en|>', special: true },
    ],
  });
}

function makeFakeSessions(opts: {
  readonly nextTokenIds: readonly number[];
  readonly nanLogits?: boolean;
  readonly boolMask?: boolean;
  readonly onDecoderStep?: (step: number, inputId: number, selfCacheLen: number) => void;
}): {
  encoder: CohereInferenceSessionLike;
  cacheInit: CohereInferenceSessionLike;
  decoder: CohereInferenceSessionLike;
  getDecoderCalls: () => number;
} {
  let decCalls = 0;
  const encoder: CohereInferenceSessionLike = {
    async run() {
      return {
        last_hidden_state: new ort.Tensor('float32', new Float32Array(768), [1, 1, 768]),
        'output.attention_mask': opts.boolMask
          ? new ort.Tensor('bool', new Uint8Array([1]), [1, 1])
          : new ort.Tensor('int32', new Int32Array([1]), [1, 1]),
      };
    },
    async release() {},
  };
  const cacheInit: CohereInferenceSessionLike = {
    async run(feeds) {
      expect(feeds['encoder_outputs.attention_mask']?.type).toBe('int32');
      const out: Record<string, ort.Tensor> = {};
      for (let l = 0; l < 4; l += 1) {
        out[`cache.cross_attention_cache.layers.${l}.keys`] = new ort.Tensor('float32', new Float32Array(8 * 128), [1, 8, 1, 128]);
        out[`cache.cross_attention_cache.layers.${l}.values`] = new ort.Tensor('float32', new Float32Array(8 * 128), [1, 8, 1, 128]);
      }
      return out;
    },
    async release() {},
  };
  const decoder: CohereInferenceSessionLike = {
    async run(feeds) {
      const step = decCalls;
      decCalls += 1;
      const inId = Number((feeds['decoder_input_ids']!.data as BigInt64Array)[0]);
      const prevLen = Number(feeds['input.cache.self_attention_cache.layers.0.keys']!.dims[2]);
      opts.onDecoderStep?.(step, inId, prevLen);

      const logits = new Float32Array(120);
      if (opts.nanLogits) {
        logits.fill(Number.NaN);
      } else {
        logits.fill(-10);
        const pick = opts.nextTokenIds[step] ?? 3;
        logits[pick] = 10;
      }
      const out: Record<string, ort.Tensor> = {
        logits: new ort.Tensor('float32', logits, [1, 1, logits.length]),
      };
      for (let l = 0; l < 4; l += 1) {
        out[`output.cache.self_attention_cache.layers.${l}.keys`] = new ort.Tensor(
          'float32',
          new Float32Array(4 * (prevLen + 1) * 128),
          [1, 4, prevLen + 1, 128],
        );
        out[`output.cache.self_attention_cache.layers.${l}.values`] = new ort.Tensor(
          'float32',
          new Float32Array(4 * (prevLen + 1) * 128),
          [1, 4, prevLen + 1, 128],
        );
      }
      return out;
    },
    async release() {},
  };
  return { encoder, cacheInit, decoder, getDecoderCalls: () => decCalls };
}

describe('cohereTranscribeOnnx helpers', () => {
  it('exports the canonical model id, pinned commit revision, and integrity specs for all nine files', () => {
    expect(COHERE_TRANSCRIBE_NANO_ID).toBe('melser/cohere-transcribe-2.0-nano-onnx');
    expect(COHERE_NANO_REVISION).toMatch(/^[0-9a-f]{40}$/);
    expect(COHERE_NANO_FILES).toHaveLength(9);
    for (const rel of COHERE_NANO_FILES) {
      const pin = COHERE_NANO_PINNED_FILES[rel];
      expect(pin?.bytes).toBeGreaterThan(0);
      expect(pin?.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('computes an exact 512-point FFT on an impulse and a single harmonic bin', () => {
    const re = new Float32Array(512);
    const im = new Float32Array(512);
    re[0] = 1;
    fft512(re, im);
    for (let k = 0; k < 512; k += 1) {
      expect(re[k]).toBeCloseTo(1, 5);
      expect(im[k]).toBeCloseTo(0, 5);
    }

    const bin = 16;
    const toneRe = new Float32Array(512);
    const toneIm = new Float32Array(512);
    for (let n = 0; n < 512; n += 1) {
      toneRe[n] = Math.cos((2 * Math.PI * bin * n) / 512);
    }
    fft512(toneRe, toneIm);
    expect(Math.hypot(toneRe[bin]!, toneIm[bin]!)).toBeCloseTo(256, 3);
    expect(Math.hypot(toneRe[512 - bin]!, toneIm[512 - bin]!)).toBeCloseTo(256, 3);
    expect(Math.hypot(toneRe[0]!, toneIm[0]!)).toBeLessThan(1e-3);
  });

  it('produces standardized NeMo log-mel features with trailing zeroed pad frame, short-audio handling, and NaN safety', () => {
    const frontend = makeSyntheticFrontend();
    const tiny = computeCohereMelFeatures(new Float32Array(40), frontend);
    expect(tiny.validFrames).toBe(1);
    expect(tiny.totalFrames).toBe(2);

    const audio = new Float32Array(1600);
    for (let i = 0; i < audio.length; i += 1) {
      audio[i] = Math.sin((2 * Math.PI * 440 * i) / 16000) * 0.4;
    }
    audio[10] = Number.NaN;
    audio[20] = Number.POSITIVE_INFINITY;

    const mel = computeCohereMelFeatures(audio, frontend);
    expect(mel.validFrames).toBe(10);
    expect(mel.totalFrames).toBe(11);
    expect(mel.features.length).toBe(11 * 128);
    expect(Array.from(mel.attentionMask)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0]);

    for (let i = 0; i < mel.features.length; i += 1) {
      expect(Number.isFinite(mel.features[i])).toBe(true);
    }
    for (let m = 0; m < 128; m += 1) {
      expect(mel.features[10 * 128 + m]).toBe(0);
    }
    let binZeroMean = 0;
    for (let f = 0; f < mel.validFrames; f += 1) {
      binZeroMean += mel.features[f * 128]!;
    }
    expect(Math.abs(binZeroMean / mel.validFrames)).toBeLessThan(1e-4);

    expect(() => computeCohereMelFeatures(audio, new Float32Array(100))).toThrow(/Invalid frontend\.f32/);
  });

  it('chunks long audio at the quietest energy boundary without losing samples', () => {
    const exact = new Float32Array(560_000);
    expect(splitAudioIntoChunks(exact)).toEqual([exact]);
    const plusOne = new Float32Array(560_001);
    const twoChunks = splitAudioIntoChunks(plusOne);
    expect(twoChunks.length).toBe(2);
    expect(twoChunks[0]!.length + twoChunks[1]!.length).toBe(560_001);

    const audio = new Float32Array(12_000).fill(0.5);
    audio.fill(0, 6800, 7600);
    const chunks = splitAudioIntoChunks(audio, 8000, 2000, 400);
    expect(chunks.length).toBe(2);
    expect(chunks[0]!.length + chunks[1]!.length).toBe(audio.length);
    expect(chunks[0]!.length).toBeGreaterThanOrEqual(6800);
    expect(chunks[0]!.length).toBeLessThanOrEqual(7600);
  });

  it('decodes SentencePiece spaces, skips special tokens, reconstructs UTF-8 bytes, and rejects empty or unknown vocab', () => {
    const tokenizer = makeTestTokenizer();
    expect(decodeCohereTokens([62, 100, 101, 102, 103, 104, 105, 106, 107, 108, 3], tokenizer)).toBe(
      'Hello, café 5€',
    );
    expect(() => parseCohereTokenizer({})).toThrow(/vocabulary is empty/i);
    expect(() => decodeCohereTokens([9999], tokenizer)).toThrow(/unknown token id 9999/i);
  });

  it('joins CJK chunk boundaries without adding spaces while preserving spaces for Latin text', () => {
    expect(joinChunkTranscripts(['Hello', 'world'])).toBe('Hello world');
    expect(joinChunkTranscripts(['東京', 'タワー'])).toBe('東京タワー');
    expect(joinChunkTranscripts(['こんにちは、', '世界。'])).toBe('こんにちは、世界。');
    expect(joinChunkTranscripts(['API', 'テスト'])).toBe('API テスト');
  });

  it('runs prompt forcing, converts bool masks, rotates KV caches, preserves verbatim fallback, and throws on NaN logits', async () => {
    const frontend = makeSyntheticFrontend();
    const tokenizer = makeTestTokenizer();
    const manifest: CohereManifest = {
      eos_token_id: 3,
      max_length: 32,
      prompts: {
        auto: { clean: [10, 20], verbatim: [10, 25] },
      },
    };

    const seenInputs: number[] = [];
    const seenCacheLens: number[] = [];
    const fake = makeFakeSessions({
      // Prompt length 2: step 0 feeds 10, step 1 feeds 25 (outputs 100), step 2 feeds 100 (outputs 109), step 3 feeds 109 (outputs 3 EOS)
      nextTokenIds: [0, 100, 109, 3],
      boolMask: true,
      onDecoderStep: (_step, id, len) => {
        seenInputs.push(id);
        seenCacheLens.push(len);
      },
    });
    const session = createCohereTranscribeSessionFromSessions({
      manifest,
      frontendF32: frontend,
      tokenizer,
      ...fake,
    });

    const text = await session.transcribe(new Float32Array(320), { language: 'unknown-lang', mode: 'verbatim' });
    expect(text).toBe('Hello world');
    expect(seenInputs).toEqual([10, 25, 100, 109]);
    expect(seenCacheLens).toEqual([0, 1, 2, 3]);
    expect(await session.transcribe(new Float32Array(0))).toBe('');

    const nanFake = makeFakeSessions({ nextTokenIds: [], nanLogits: true });
    const nanSession = createCohereTranscribeSessionFromSessions({
      manifest,
      frontendF32: frontend,
      tokenizer,
      ...nanFake,
    });
    await expect(nanSession.transcribe(new Float32Array(320))).rejects.toThrow(/non-finite logits/i);
  });

  it('preempts a microtask-only decode loop via macrotask yield when AbortSignal fires', async () => {
    const frontend = makeSyntheticFrontend();
    const tokenizer = makeTestTokenizer();
    const manifest: CohereManifest = {
      eos_token_id: 3,
      max_length: 60,
      prompts: { auto: { clean: [10, 20], verbatim: [10, 21] } },
    };
    const fake = makeFakeSessions({
      nextTokenIds: Array.from({ length: 60 }, () => 100),
    });
    const session = createCohereTranscribeSessionFromSessions({
      manifest,
      frontendF32: frontend,
      tokenizer,
      ...fake,
    });

    const abort = new AbortController();
    // Fires on the next macrotask, just like a worker `onmessage` for a final dictation request
    setTimeout(() => abort.abort(), 0);
    const out = await session.transcribe(new Float32Array(320), { signal: abort.signal, maxTokens: 60 });
    expect(out).toBe('');
    expect(fake.getDecoderCalls()).toBeLessThan(20);
  });

  it('verifies pinned size and SHA-256, evicts corrupt cache entries, and refuses to cache mismatched responses', async () => {
    const payload = new TextEncoder().encode('cohere-ok-payload');
    const digestBuf = await crypto.subtle.digest('SHA-256', payload);
    const expectedSha = Array.from(new Uint8Array(digestBuf), (b) => b.toString(16).padStart(2, '0')).join('');
    const pinned = { bytes: payload.byteLength, sha256: expectedSha };

    const store = new Map<string, Response>();
    const fakeCache = {
      match: vi.fn(async (url: string) => store.get(url)?.clone()),
      put: vi.fn(async (url: string, res: Response) => {
        store.set(url, res.clone());
      }),
      delete: vi.fn(async (url: string) => store.delete(url)),
    } as unknown as Cache;
    const fakeCacheStorage = {
      open: vi.fn(async () => fakeCache),
    } as unknown as CacheStorage;

    // Seed corrupt HTML response into cache (e.g. captive portal)
    store.set('https://example.test/file.bin', new Response('<html>portal</html>', { status: 200 }));
    const fetchOk = vi.fn(async () => new Response(payload, { status: 200 }));

    const bytes = await fetchModelBytes('https://example.test/file.bin', true, {
      label: 'file.bin',
      expected: pinned,
      fetchFn: fetchOk as unknown as typeof fetch,
      cacheStorage: fakeCacheStorage,
    });
    expect(Array.from(bytes)).toEqual(Array.from(payload));
    expect(fakeCache.delete).toHaveBeenCalledWith('https://example.test/file.bin');
    expect(fetchOk).toHaveBeenCalledTimes(1);
    expect(fakeCache.put).toHaveBeenCalledTimes(1);

    // Second read hits valid cache without calling fetch
    const cached = await fetchModelBytes('https://example.test/file.bin', true, {
      label: 'file.bin',
      expected: pinned,
      fetchFn: fetchOk as unknown as typeof fetch,
      cacheStorage: fakeCacheStorage,
    });
    expect(Array.from(cached)).toEqual(Array.from(payload));
    expect(fetchOk).toHaveBeenCalledTimes(1);

    // Tampered network payload is rejected and never cached
    const badStore = new Map<string, Response>();
    const badCache = {
      match: vi.fn(async () => undefined),
      put: vi.fn(async (url: string, res: Response) => badStore.set(url, res)),
      delete: vi.fn(async () => true),
    } as unknown as Cache;
    const tampered = new TextEncoder().encode('cohere-XX-payload');
    await expect(
      fetchModelBytes('https://example.test/bad.bin', true, {
        label: 'bad.bin',
        expected: pinned,
        fetchFn: (async () => new Response(tampered, { status: 200 })) as unknown as typeof fetch,
        cacheStorage: { open: async () => badCache } as unknown as CacheStorage,
      }),
    ).rejects.toThrow(/SHA-256 mismatch/i);
    expect(badCache.put).not.toHaveBeenCalled();
  });
});
