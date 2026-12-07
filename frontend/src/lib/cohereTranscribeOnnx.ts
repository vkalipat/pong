// Self-contained local ONNX runtime for CohereLabs/cohere-transcribe-2.0-nano
// (450M FastConformer encoder + 4-layer GQA cached decoder, 4-bit MatMulNBits quantized).
// Runs directly inside Pong's Web Worker via onnxruntime-web/webgpu (same WASM build as transformers.js)
// with zero Python dependencies and zero runtime audio egress.
import * as ort from 'onnxruntime-web/webgpu';
import coherePin from './cohereTranscribePin.json';

export const COHERE_TRANSCRIBE_NANO_ID = 'melser/cohere-transcribe-2.0-nano-onnx' as const;
export const COHERE_NANO_REVISION = coherePin.revision;

export interface PinnedFileSpec {
  readonly bytes: number;
  readonly sha256: string;
}

export const COHERE_NANO_PINNED_FILES: Readonly<Record<string, PinnedFileSpec>> = coherePin.files;

export const COHERE_NANO_FILES = [
  'manifest.json',
  'frontend.f32',
  'tokenizer.json',
  'cache_init/model.onnx',
  'cache_init/model.onnx.data',
  'decoder/model.onnx',
  'decoder/model.onnx.data',
  'encoder/model.onnx',
  'encoder/model.onnx.data',
] as const;

const CACHE_PREFIX = 'pong-cohere-stt-';
const CACHE_NAME = `${CACHE_PREFIX}${COHERE_NANO_REVISION.slice(0, 8)}`;
const HF_RESOLVE_BASE = 'https://huggingface.co';
const FFT_SIZE = 512;
const HALF_FFT = 257;
const WIN_SIZE = 400;
const HOP_SIZE = 160;
const MEL_BINS = 128;
const PAD_LEFT = (FFT_SIZE - WIN_SIZE) / 2; // 56
const LOG_GUARD = 5.960464477539063e-8; // 2^-24
const PREEMPHASIS = 0.97;
const DITHER = 1e-5;
const NUM_DECODER_LAYERS = 4;
const SELF_KV_HEADS = 4;
const HEAD_DIM = 128;
const DEFAULT_EOS_ID = 3;
const DEFAULT_MAX_LENGTH = 512;
const DEFAULT_PROMPT_AUTO_CLEAN = [13764, 7, 4, 5, 222, 21] as const;
const DEFAULT_PROMPT_AUTO_VERBATIM = [13764, 7, 4, 5, 221, 21] as const;
const CJK_CHAR_RE = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;

export function configureCohereOrtWasm(wasmPaths: { readonly mjs: string; readonly wasm: string }): void {
  ort.env.wasm.wasmPaths = wasmPaths;
}

// ---------------------------------------------------------------------------
// Precomputed 512-point radix-2 FFT tables
// ---------------------------------------------------------------------------

const BIT_REV_512 = new Uint16Array(FFT_SIZE);
const COS_512 = new Float32Array(FFT_SIZE / 2);
const SIN_512 = new Float32Array(FFT_SIZE / 2);

(() => {
  for (let i = 0; i < FFT_SIZE; i += 1) {
    let x = i;
    let r = 0;
    for (let b = 0; b < 9; b += 1) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    BIT_REV_512[i] = r;
  }
  for (let i = 0; i < FFT_SIZE / 2; i += 1) {
    const angle = (-2 * Math.PI * i) / FFT_SIZE;
    COS_512[i] = Math.cos(angle);
    SIN_512[i] = Math.sin(angle);
  }
})();

export function fft512(re: Float32Array, im: Float32Array): void {
  for (let i = 0; i < FFT_SIZE; i += 1) {
    const j = BIT_REV_512[i]!;
    if (j > i) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
  }
  for (let len = 2; len <= FFT_SIZE; len <<= 1) {
    const half = len >> 1;
    const step = FFT_SIZE / len;
    for (let start = 0; start < FFT_SIZE; start += len) {
      for (let k = 0; k < half; k += 1) {
        const tw = k * step;
        const wr = COS_512[tw]!;
        const wi = SIN_512[tw]!;
        const i1 = start + k;
        const i2 = i1 + half;
        const xr = re[i2]!;
        const xi = im[i2]!;
        const vr = wr * xr - wi * xi;
        const vi = wr * xi + wi * xr;
        re[i2] = re[i1]! - vr;
        im[i2] = im[i1]! - vi;
        re[i1] = re[i1]! + vr;
        im[i1] = im[i1]! + vi;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// NeMo log-mel frontend matching melser/whisperian FORMAT.md
// ---------------------------------------------------------------------------

export interface CohereMelFeatures {
  readonly features: Float32Array;
  readonly attentionMask: Uint8Array;
  readonly totalFrames: number;
  readonly validFrames: number;
}

/** Deterministic fast PRNG for 1e-5 audio dither so silence has stable variance. */
function makeSeededNormal(seed: number): () => number {
  let s = (seed | 0) || 1;
  let spare: number | null = null;
  const nextUniform = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) + 1) / 4294967297;
  };
  return () => {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    const u1 = nextUniform();
    const u2 = nextUniform();
    const r = Math.sqrt(-2 * Math.log(u1));
    const theta = 2 * Math.PI * u2;
    spare = r * Math.sin(theta);
    return r * Math.cos(theta);
  };
}

/**
 * Computes normalized 128-bin NeMo log-mel features `[1, validFrames + 1, 128]` and boolean mask
 * from mono 16 kHz PCM using `frontend.f32` (400 Hann window + 128x257 mel matrix).
 */
export function computeCohereMelFeatures(waveform: Float32Array, frontendF32: Float32Array): CohereMelFeatures {
  const expectedLen = WIN_SIZE + MEL_BINS * HALF_FFT;
  if (frontendF32.length < expectedLen) {
    throw new Error(`Invalid frontend.f32 length: expected >= ${expectedLen}, got ${frontendF32.length}`);
  }
  const win = frontendF32.subarray(0, WIN_SIZE);
  const melMatrix = frontendF32.subarray(WIN_SIZE, expectedLen);

  // Ensure at least one valid frame
  const n = Math.max(HOP_SIZE, waveform.length);
  const dithered = new Float32Array(n);
  const randn = makeSeededNormal(n);
  for (let i = 0; i < n; i += 1) {
    const raw = i < waveform.length ? waveform[i]! : 0;
    const sample = Number.isFinite(raw) ? raw : 0;
    dithered[i] = sample + DITHER * randn();
  }

  // Pre-emphasis: x[t] - 0.97 * x[t-1], retaining x[0]
  const pre = new Float32Array(n);
  pre[0] = dithered[0]!;
  for (let t = 1; t < n; t += 1) {
    pre[t] = dithered[t]! - PREEMPHASIS * dithered[t - 1]!;
  }

  const validFrames = Math.floor(n / HOP_SIZE);
  const totalFrames = validFrames + 1;
  const features = new Float32Array(totalFrames * MEL_BINS);
  const attentionMask = new Uint8Array(totalFrames);
  attentionMask.fill(1, 0, validFrames);

  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const power = new Float32Array(HALF_FFT);

  for (let f = 0; f < validFrames; f += 1) {
    re.fill(0);
    im.fill(0);
    const center = f * HOP_SIZE;
    const baseSrc = center - WIN_SIZE / 2;
    for (let k = 0; k < WIN_SIZE; k += 1) {
      const srcIdx = baseSrc + k;
      if (srcIdx >= 0 && srcIdx < n) {
        re[PAD_LEFT + k] = pre[srcIdx]! * win[k]!;
      }
    }
    fft512(re, im);
    for (let b = 0; b < HALF_FFT; b += 1) {
      const rv = re[b]!;
      const iv = im[b]!;
      power[b] = rv * rv + iv * iv;
    }

    const frameOffset = f * MEL_BINS;
    for (let m = 0; m < MEL_BINS; m += 1) {
      const rowOffset = m * HALF_FFT;
      let energy = 0;
      for (let b = 0; b < HALF_FFT; b += 1) {
        energy += melMatrix[rowOffset + b]! * power[b]!;
      }
      features[frameOffset + m] = Math.log(energy + LOG_GUARD);
    }
  }

  // Per-mel-bin standardization over valid frames using sample std (ddof = 1) + 1e-5
  const invCount = 1 / validFrames;
  const invVarDenom = validFrames > 1 ? 1 / (validFrames - 1) : 0;
  for (let m = 0; m < MEL_BINS; m += 1) {
    let sum = 0;
    for (let f = 0; f < validFrames; f += 1) {
      sum += features[f * MEL_BINS + m]!;
    }
    const mean = sum * invCount;
    let sqSum = 0;
    for (let f = 0; f < validFrames; f += 1) {
      const diff = features[f * MEL_BINS + m]! - mean;
      sqSum += diff * diff;
    }
    const denom = Math.sqrt(sqSum * invVarDenom) + 1e-5;
    for (let f = 0; f < validFrames; f += 1) {
      const idx = f * MEL_BINS + m;
      features[idx] = (features[idx]! - mean) / denom;
    }
    // Additional padded frame at f === validFrames stays 0
    features[validFrames * MEL_BINS + m] = 0;
  }

  return { features, attentionMask, totalFrames, validFrames };
}

// ---------------------------------------------------------------------------
// Long-audio chunking at quiet energy boundaries
// ---------------------------------------------------------------------------

export function splitAudioIntoChunks(
  audio: Float32Array,
  maxChunkSamples = 560_000,
  boundarySearchSamples = 80_000,
  energyWindowSamples = 1600,
): Float32Array[] {
  const maxChunk = Math.max(1600, Math.floor(maxChunkSamples));
  const winSamples = Math.max(160, Math.min(Math.floor(energyWindowSamples), maxChunk));
  const searchSamples = Math.max(0, Math.min(Math.floor(boundarySearchSamples), maxChunk - winSamples));
  if (audio.length <= maxChunk) return [audio];
  const chunks: Float32Array[] = [];
  let start = 0;
  while (start < audio.length) {
    const remaining = audio.length - start;
    if (remaining <= maxChunk) {
      chunks.push(audio.subarray(start));
      break;
    }
    const hardEnd = start + maxChunk;
    const searchStart = Math.max(start + winSamples, hardEnd - searchSamples);
    let bestCut = hardEnd;
    let minEnergy = Number.POSITIVE_INFINITY;
    const step = Math.max(160, Math.floor(winSamples / 4));
    for (let pos = searchStart; pos + winSamples <= hardEnd; pos += step) {
      let e = 0;
      for (let i = 0; i < winSamples; i += 1) {
        const v = audio[pos + i]!;
        e += v * v;
      }
      if (e < minEnergy) {
        minEnergy = e;
        bestCut = pos + Math.floor(winSamples / 2);
      }
    }
    chunks.push(audio.subarray(start, bestCut));
    start = bestCut;
  }
  return chunks;
}

// ---------------------------------------------------------------------------
// SentencePiece BPE + UTF-8 byte-fallback tokenizer decoder
// ---------------------------------------------------------------------------

export interface CohereTokenizerData {
  readonly idToToken: readonly string[];
  readonly specialIds: ReadonlySet<number>;
}

const BYTE_TOKEN_RE = /^<0x([0-9A-Fa-f]{2})>$/;
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export function parseCohereTokenizer(raw: unknown): CohereTokenizerData {
  const obj = raw as {
    model?: { vocab?: Record<string, number> };
    added_tokens?: readonly { id: number; content: string; special?: boolean }[];
  };
  const vocab = obj?.model?.vocab ?? {};
  const idToToken: string[] = [];
  for (const [token, id] of Object.entries(vocab)) {
    if (Number.isInteger(id) && id >= 0) idToToken[id] = token;
  }
  const specialIds = new Set<number>();
  for (const entry of obj?.added_tokens ?? []) {
    if (Number.isInteger(entry.id) && entry.id >= 0) {
      idToToken[entry.id] = entry.content;
      if (entry.special) specialIds.add(entry.id);
    }
  }
  let regularCount = 0;
  for (let id = 0; id < idToToken.length; id += 1) {
    if (idToToken[id] !== undefined && !specialIds.has(id)) {
      regularCount += 1;
      break;
    }
  }
  if (regularCount === 0) {
    throw new Error('Cohere tokenizer vocabulary is empty or invalid');
  }
  return { idToToken, specialIds };
}

export function decodeCohereTokens(tokenIds: readonly number[], tokenizer: CohereTokenizerData): string {
  const parts: string[] = [];
  let byteBuf: number[] = [];

  const flushBytes = () => {
    if (byteBuf.length === 0) return;
    parts.push(utf8Decoder.decode(Uint8Array.from(byteBuf)));
    byteBuf = [];
  };

  for (const id of tokenIds) {
    if (tokenizer.specialIds.has(id)) continue;
    const piece = tokenizer.idToToken[id];
    if (piece === undefined) {
      throw new Error(`Cohere tokenizer cannot decode unknown token id ${id}`);
    }
    if (!piece) continue;
    const byteMatch = BYTE_TOKEN_RE.exec(piece);
    if (byteMatch) {
      byteBuf.push(Number.parseInt(byteMatch[1]!, 16));
      continue;
    }
    flushBytes();
    parts.push(piece.replace(/\u2581/g, ' '));
  }
  flushBytes();

  let text = parts.join('');
  if (text.startsWith(' ')) text = text.slice(1);
  return text.trim();
}

/** Joins chunk transcripts without inserting ASCII spaces across CJK (Han/Kana) boundaries. */
export function joinChunkTranscripts(chunks: readonly string[]): string {
  let out = '';
  for (const raw of chunks) {
    const part = raw.trim();
    if (!part) continue;
    if (!out) {
      out = part;
      continue;
    }
    const prevLast = out[out.length - 1]!;
    const nextFirst = part[0]!;
    const omitSpace = CJK_CHAR_RE.test(prevLast) && CJK_CHAR_RE.test(nextFirst);
    out += omitSpace ? part : ` ${part}`;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Manifest & file fetching (local offline /models/ or cached Hugging Face)
// ---------------------------------------------------------------------------

export interface CohereManifest {
  readonly eos_token_id: number;
  readonly max_length: number;
  readonly max_chunk_samples?: number;
  readonly boundary_search_samples?: number;
  readonly energy_window_samples?: number;
  readonly prompts: Readonly<Record<string, Readonly<{ verbatim: readonly number[]; clean: readonly number[] }>>>;
  readonly files?: Readonly<Record<string, { readonly bytes?: number }>>;
}

async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') return null;
  const view =
    bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? (bytes.buffer as ArrayBuffer)
      : bytes.slice().buffer;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', view);
  const out = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < out.length; i += 1) {
    hex += out[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

export async function verifyPinnedFileBytes(
  label: string,
  bytes: Uint8Array,
  expected?: PinnedFileSpec,
): Promise<void> {
  if (!expected) return;
  if (bytes.byteLength !== expected.bytes) {
    throw new Error(`Size mismatch for ${label}: expected ${expected.bytes} bytes, got ${bytes.byteLength}`);
  }
  const actualHash = await sha256Hex(bytes);
  if (actualHash && actualHash !== expected.sha256) {
    throw new Error(`SHA-256 mismatch for ${label}: expected ${expected.sha256}, got ${actualHash}`);
  }
}

async function readStreamIntoBuffer(
  res: Response,
  expectedBytes: number | undefined,
  onChunk?: (loadedBytes: number) => void,
): Promise<Uint8Array> {
  const contentLength = Number(res.headers.get('content-length') || '0');
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    // Pre-allocate a single exact buffer when byte length is pinned to avoid chunk+merge RAM duplication
    if (expectedBytes && expectedBytes > 0) {
      const target = new Uint8Array(expectedBytes);
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          if (received + value.byteLength > expectedBytes) {
            await reader.cancel().catch(() => undefined);
            throw new Error(`Response exceeded pinned size (${expectedBytes} bytes)`);
          }
          target.set(value, received);
          received += value.byteLength;
          onChunk?.(received);
        }
      }
      return received === expectedBytes ? target : target.subarray(0, received);
    }

    const chunks: Uint8Array[] = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        received += value.byteLength;
        onChunk?.(received);
      }
    }
    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const c of chunks) {
      bytes.set(c, offset);
      offset += c.byteLength;
    }
    return bytes;
  }

  const bytes = new Uint8Array(await res.arrayBuffer());
  onChunk?.(bytes.byteLength || contentLength);
  return bytes;
}

export async function fetchModelBytes(
  url: string,
  useCache: boolean,
  options: {
    readonly label?: string;
    readonly expected?: PinnedFileSpec;
    readonly onChunk?: (loadedBytes: number) => void;
    readonly signal?: AbortSignal;
    readonly fetchFn?: typeof fetch;
    readonly cacheStorage?: CacheStorage;
  } = {},
): Promise<Uint8Array> {
  const label = options.label ?? url;
  const fetchFn = options.fetchFn ?? fetch;
  const cacheStorage = options.cacheStorage ?? (typeof caches !== 'undefined' ? caches : undefined);

  let cache: Cache | null = null;
  if (useCache && cacheStorage) {
    try {
      cache = await cacheStorage.open(CACHE_NAME);
      const hit = await cache.match(url);
      if (hit && hit.ok) {
        const cachedBytes = new Uint8Array(await hit.arrayBuffer());
        try {
          await verifyPinnedFileBytes(label, cachedBytes, options.expected);
          options.onChunk?.(cachedBytes.byteLength);
          return cachedBytes;
        } catch {
          // Evict corrupted or stale cached entry and fall through to a fresh network fetch
          await cache.delete(url).catch(() => undefined);
        }
      }
    } catch {
      cache = null;
    }
  }

  const res = await fetchFn(url, { signal: options.signal });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${label}: HTTP ${res.status}`);
  }

  const bytes = await readStreamIntoBuffer(res, options.expected?.bytes, options.onChunk);
  await verifyPinnedFileBytes(label, bytes, options.expected);

  if (cache) {
    try {
      const body =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? (bytes.buffer as ArrayBuffer)
          : new Blob([bytes as BlobPart]);
      await cache.put(
        url,
        new Response(body, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        }),
      );
    } catch (err) {
      console.warn(`[pong-stt] Unable to cache ${label}:`, err);
    }
  }

  return bytes;
}

// ---------------------------------------------------------------------------
// 3-graph ONNX Runtime session runner
// ---------------------------------------------------------------------------

export interface CohereTranscribeOptions {
  readonly language?: string;
  readonly mode?: 'clean' | 'verbatim';
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
}

export interface CohereTranscribeSession {
  transcribe(audio16k: Float32Array, options?: CohereTranscribeOptions): Promise<string>;
  dispose(): Promise<void>;
}

export interface LoadCohereOptions {
  readonly modelId: string;
  readonly local: boolean;
  readonly localBasePath: string;
  readonly onProgress?: (progressPct: number, file?: string) => void;
  readonly signal?: AbortSignal;
}

function cacheSuffix(name: string): string {
  if (name.startsWith('input.')) return name.slice('input.'.length);
  if (name.startsWith('output.')) return name.slice('output.'.length);
  return name;
}

function disposeTensorSafe(t: ort.Tensor | undefined): void {
  try {
    t?.dispose?.();
  } catch {
    // Ignore already-disposed tensors
  }
}

function createAbortError(): Error {
  const err = new Error('Operation aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * Yields a real macrotask turn so worker `onmessage` events (e.g. final dictation preempting
 * an in-flight partial or cancel) can run even when WASM `session.run()` settles via microtasks.
 */
function yieldMacrotask(): Promise<void> {
  if (typeof MessageChannel !== 'undefined') {
    return new Promise((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        ch.port1.close();
        ch.port2.close();
        resolve();
      };
      ch.port2.postMessage(null);
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export interface CohereInferenceSessionLike {
  run(feeds: Record<string, ort.Tensor>): Promise<ort.InferenceSession.OnnxValueMapType>;
  release(): Promise<void>;
}

export function createCohereTranscribeSessionFromSessions(input: {
  readonly manifest: CohereManifest;
  readonly frontendF32: Float32Array;
  readonly tokenizer: CohereTokenizerData;
  readonly encoder: CohereInferenceSessionLike;
  readonly cacheInit: CohereInferenceSessionLike;
  readonly decoder: CohereInferenceSessionLike;
}): CohereTranscribeSession {
  const { encoder, cacheInit, decoder } = input;
  let disposed = false;

  const transcribeChunk = async (chunk: Float32Array, options?: CohereTranscribeOptions): Promise<string> => {
    if (disposed) throw new Error('Cohere Transcribe session was disposed');
    const signal = options?.signal;
    if (signal?.aborted) return '';

    const { features, attentionMask, totalFrames } = computeCohereMelFeatures(chunk, input.frontendF32);
    const featTensor = new ort.Tensor('float32', features, [1, totalFrames, MEL_BINS]);
    const maskTensor = new ort.Tensor('bool', attentionMask, [1, totalFrames]);

    let encOut: ort.InferenceSession.OnnxValueMapType | null = null;
    let hiddenTensor: ort.Tensor | null = null;
    let crossOut: ort.InferenceSession.OnnxValueMapType | null = null;
    const selfCache = new Map<string, ort.Tensor>();
    let outMaskTensor: ort.Tensor | null = null;

    try {
      encOut = await encoder.run({
        input_features: featTensor,
        'input.attention_mask': maskTensor,
      });
      const hidden = encOut['last_hidden_state'];
      const rawOutMask = encOut['output.attention_mask'];
      if (!hidden || !rawOutMask) {
        throw new Error('Cohere encoder returned incomplete outputs');
      }
      hiddenTensor = hidden;

      if (signal) await yieldMacrotask();
      if (signal?.aborted) {
        outMaskTensor = rawOutMask;
        return '';
      }

      // Ensure encoder output mask is INT32 as expected by cache_init and decoder
      if (rawOutMask.type === 'int32') {
        outMaskTensor = rawOutMask;
      } else {
        const src = rawOutMask.data as ArrayLike<number | boolean>;
        const arr = new Int32Array(src.length);
        for (let i = 0; i < src.length; i += 1) arr[i] = src[i] ? 1 : 0;
        outMaskTensor = new ort.Tensor('int32', arr, [...rawOutMask.dims]);
        disposeTensorSafe(rawOutMask);
      }

      crossOut = await cacheInit.run({
        'encoder_outputs.last_hidden_state': hidden,
        'encoder_outputs.attention_mask': outMaskTensor,
      });
      disposeTensorSafe(hiddenTensor);
      hiddenTensor = null;

      if (signal) await yieldMacrotask();
      if (signal?.aborted) return '';

      const crossByKey = new Map<string, ort.Tensor>();
      for (const [name, tensor] of Object.entries(crossOut)) {
        crossByKey.set(cacheSuffix(name), tensor);
      }

      // Initialize empty decoder self-attention KV cache [1, 4, 0, 128]
      for (let layer = 0; layer < NUM_DECODER_LAYERS; layer += 1) {
        selfCache.set(
          `cache.self_attention_cache.layers.${layer}.keys`,
          new ort.Tensor('float32', new Float32Array(0), [1, SELF_KV_HEADS, 0, HEAD_DIM]),
        );
        selfCache.set(
          `cache.self_attention_cache.layers.${layer}.values`,
          new ort.Tensor('float32', new Float32Array(0), [1, SELF_KV_HEADS, 0, HEAD_DIM]),
        );
      }

      const lang = options?.language ?? 'auto';
      const mode = options?.mode ?? 'clean';
      const defaultPrompt = mode === 'verbatim' ? DEFAULT_PROMPT_AUTO_VERBATIM : DEFAULT_PROMPT_AUTO_CLEAN;
      const prompt =
        input.manifest.prompts?.[lang]?.[mode] ??
        input.manifest.prompts?.auto?.[mode] ??
        defaultPrompt;
      const eosId = input.manifest.eos_token_id ?? DEFAULT_EOS_ID;
      const maxSteps = Math.min(options?.maxTokens ?? input.manifest.max_length ?? DEFAULT_MAX_LENGTH, 512);

      const generated: number[] = [];
      let nextToken = prompt[0] ?? 13764;
      const tokenBuf = new BigInt64Array(1);

      for (let step = 0; step < maxSteps; step += 1) {
        if (signal) {
          if (step > 0 && step % 2 === 0) await yieldMacrotask();
          if (signal.aborted) return '';
        }
        const tok = step < prompt.length ? prompt[step]! : nextToken;
        tokenBuf[0] = BigInt(tok);
        const idTensor = new ort.Tensor('int64', tokenBuf, [1, 1]);

        const feeds: Record<string, ort.Tensor> = {
          decoder_input_ids: idTensor,
          'encoder_outputs.attention_mask': outMaskTensor,
        };
        for (const [k, v] of selfCache) {
          feeds[`input.${k}`] = v;
        }
        for (const [k, v] of crossByKey) {
          feeds[`input.${k}`] = v;
        }

        let decOut: ort.InferenceSession.OnnxValueMapType;
        try {
          decOut = await decoder.run(feeds);
        } finally {
          disposeTensorSafe(idTensor);
        }

        const logits = decOut['logits'];
        if (!logits) throw new Error('Cohere decoder returned no logits');
        const logitData = logits.data as Float32Array;
        let bestId = -1;
        let bestVal = Number.NEGATIVE_INFINITY;
        for (let i = 0; i < logitData.length; i += 1) {
          const v = logitData[i]!;
          if (Number.isFinite(v) && v > bestVal) {
            bestVal = v;
            bestId = i;
          }
        }
        disposeTensorSafe(logits);

        // Rotate self-attention caches and dispose previous step buffers immediately
        for (const [name, tensor] of Object.entries(decOut)) {
          if (!name.startsWith('output.cache.self_attention_cache.')) continue;
          const key = cacheSuffix(name);
          const prev = selfCache.get(key);
          selfCache.set(key, tensor);
          if (prev && prev !== tensor) disposeTensorSafe(prev);
        }

        if (bestId < 0) {
          throw new Error('Cohere decoder produced non-finite logits');
        }

        nextToken = bestId;
        if (step >= prompt.length - 1) {
          if (nextToken === eosId) break;
          generated.push(nextToken);
        }
      }

      return decodeCohereTokens(generated, input.tokenizer);
    } finally {
      disposeTensorSafe(featTensor);
      disposeTensorSafe(maskTensor);
      disposeTensorSafe(hiddenTensor ?? undefined);
      disposeTensorSafe(outMaskTensor ?? undefined);
      for (const t of selfCache.values()) disposeTensorSafe(t);
      selfCache.clear();
      if (crossOut) {
        for (const t of Object.values(crossOut)) disposeTensorSafe(t);
      }
    }
  };

  return {
    async transcribe(audio16k: Float32Array, options?: CohereTranscribeOptions): Promise<string> {
      if (audio16k.length === 0 || options?.signal?.aborted) return '';
      const chunks = splitAudioIntoChunks(
        audio16k,
        input.manifest.max_chunk_samples ?? 560_000,
        input.manifest.boundary_search_samples ?? 80_000,
        input.manifest.energy_window_samples ?? 1600,
      );
      const transcripts: string[] = [];
      for (let i = 0; i < chunks.length; i += 1) {
        if (options?.signal) {
          if (i > 0) await yieldMacrotask();
          if (options.signal.aborted) return '';
        }
        const text = await transcribeChunk(chunks[i]!, options);
        if (text) transcripts.push(text);
      }
      return joinChunkTranscripts(transcripts);
    },
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      await Promise.allSettled([encoder.release(), cacheInit.release(), decoder.release()]);
    },
  };
}

export async function createCohereTranscribeSessionFromBuffers(input: {
  readonly manifest: CohereManifest;
  readonly frontendF32: Float32Array;
  readonly tokenizer: CohereTokenizerData;
  readonly encoderOnnx: Uint8Array;
  readonly encoderData: Uint8Array;
  readonly cacheInitOnnx: Uint8Array;
  readonly cacheInitData: Uint8Array;
  readonly decoderOnnx: Uint8Array;
  readonly decoderData: Uint8Array;
}): Promise<CohereTranscribeSession> {
  const sessionOpts = (data: Uint8Array): ort.InferenceSession.SessionOptions => ({
    executionProviders: ['wasm'],
    externalData: [{ path: 'model.onnx.data', data }],
  });

  const encoder = await ort.InferenceSession.create(input.encoderOnnx, sessionOpts(input.encoderData));
  let cacheInit: ort.InferenceSession | null = null;
  try {
    cacheInit = await ort.InferenceSession.create(input.cacheInitOnnx, sessionOpts(input.cacheInitData));
    const decoder = await ort.InferenceSession.create(input.decoderOnnx, sessionOpts(input.decoderData));
    return createCohereTranscribeSessionFromSessions({
      manifest: input.manifest,
      frontendF32: input.frontendF32,
      tokenizer: input.tokenizer,
      encoder,
      cacheInit,
      decoder,
    });
  } catch (err) {
    await Promise.allSettled([encoder.release(), cacheInit?.release()]);
    throw err;
  }
}

async function pruneStaleCohereCaches(cacheStorage?: CacheStorage): Promise<void> {
  if (!cacheStorage || typeof cacheStorage.keys !== 'function') return;
  try {
    const names = await cacheStorage.keys();
    await Promise.all(
      names
        .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
        .map((name) => cacheStorage.delete(name)),
    );
  } catch {
    // Ignore storage enumeration errors
  }
}

/**
 * Loads Cohere Transcribe 2.0 Nano ONNX from local `/models/` or cached Hugging Face Hub with progress.
 * Initializes each ONNX subgraph sequentially so large external weight buffers (352 MB encoder,
 * 99 MB decoder) can be reclaimed before fetching the next subgraph.
 */
export async function loadCohereTranscribeSession(options: LoadCohereOptions): Promise<CohereTranscribeSession> {
  const base = options.local
    ? options.localBasePath.replace(/\/+$/, '')
    : `${HF_RESOLVE_BASE}/${options.modelId}/resolve/${COHERE_NANO_REVISION}`;
  const useCache = !options.local;
  const pinnedFiles = options.modelId === COHERE_TRANSCRIBE_NANO_ID ? COHERE_NANO_PINNED_FILES : undefined;

  const checkAborted = () => {
    if (options.signal?.aborted) throw createAbortError();
  };

  checkAborted();
  if (useCache && typeof caches !== 'undefined') {
    await pruneStaleCohereCaches(caches);
  }
  const manifestBytes = await fetchModelBytes(`${base}/manifest.json`, useCache, {
    label: 'manifest.json',
    expected: pinnedFiles?.['manifest.json'],
    signal: options.signal,
  });
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as CohereManifest;

  // Compute exact total bytes from pinned specs or manifest for smooth 0..95% progress
  const expectedTotal =
    (pinnedFiles
      ? Object.values(pinnedFiles).reduce((sum, f) => sum + f.bytes, 0) - (pinnedFiles['manifest.json']?.bytes ?? 0)
      : Object.values(manifest.files ?? {}).reduce((sum, f) => sum + (f.bytes ?? 0), 0)) || 481_566_885;
  let completedBytes = 0;
  let lastReportedPct = -1;
  let lastReportedFile: string | undefined;

  const emitProgress = (pct: number, file?: string) => {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    if (clamped === lastReportedPct && file === lastReportedFile) return;
    lastReportedPct = clamped;
    lastReportedFile = file;
    options.onProgress?.(clamped, file);
  };

  const fetchTracked = async (relPath: string): Promise<Uint8Array> => {
    checkAborted();
    const expected = pinnedFiles?.[relPath];
    const expectedFile = expected?.bytes ?? manifest.files?.[relPath]?.bytes ?? 0;
    const data = await fetchModelBytes(`${base}/${relPath}`, useCache, {
      label: relPath,
      expected,
      onChunk: (loaded) => {
        const pct = Math.min(95, Math.round(((completedBytes + loaded) / expectedTotal) * 95));
        emitProgress(pct, relPath);
      },
      signal: options.signal,
    });
    completedBytes += expectedFile || data.byteLength;
    emitProgress(Math.min(95, Math.round((completedBytes / expectedTotal) * 95)), relPath);
    return data;
  };

  const loadSubgraph = async (dir: 'encoder' | 'decoder' | 'cache_init'): Promise<ort.InferenceSession> => {
    const onnx = await fetchTracked(`${dir}/model.onnx`);
    const data = await fetchTracked(`${dir}/model.onnx.data`);
    checkAborted();
    return ort.InferenceSession.create(onnx, {
      executionProviders: ['wasm'],
      externalData: [{ path: 'model.onnx.data', data }],
    });
  };

  const frontendBytes = await fetchTracked('frontend.f32');
  const frontendF32 = new Float32Array(
    frontendBytes.buffer,
    frontendBytes.byteOffset,
    Math.floor(frontendBytes.byteLength / 4),
  );
  const tokenizerBytes = await fetchTracked('tokenizer.json');
  const tokenizer = parseCohereTokenizer(JSON.parse(new TextDecoder().decode(tokenizerBytes)));

  let encoder: ort.InferenceSession | null = null;
  let decoder: ort.InferenceSession | null = null;
  let cacheInit: ort.InferenceSession | null = null;
  try {
    // Load the largest graph (352 MB encoder) first so its JS buffer can be GC'd before fetching decoder
    encoder = await loadSubgraph('encoder');
    decoder = await loadSubgraph('decoder');
    cacheInit = await loadSubgraph('cache_init');
    checkAborted();
    emitProgress(100);
    return createCohereTranscribeSessionFromSessions({
      manifest,
      frontendF32,
      tokenizer,
      encoder,
      cacheInit,
      decoder,
    });
  } catch (err) {
    await Promise.allSettled([encoder?.release(), decoder?.release(), cacheInit?.release()]);
    throw err;
  }
}
