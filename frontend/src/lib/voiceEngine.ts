// DSP and microphone capture for the composer's dot-matrix LED waveform, plus 16 kHz PCM for local STT.
import type { VoiceVisualizerFrame } from '../types/cockpit';

export const DEFAULT_VISUALIZER_COLUMNS = 48;
export const SPEECH_BAND_HZ = { min: 85, max: 4000 } as const;
export const STT_SAMPLE_RATE = 16000;
export const ANALYSER_FFT_SIZE = 256;
export const ANALYSER_SMOOTHING = 0.78;

const DEFAULT_SAMPLE_RATE = 48000;
const DEFAULT_DECAY_SMOOTHING = 0.82;
const ATTACK = 0.65;
const SPARK_THRESHOLD = 0.22;
const HIGH_BAND_BOOST = 0.6; // speech energy falls with frequency; lift the upper bands so edges still move

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Gaussian bell centred on the middle column, floored so the edges stay alive. */
function bellEnvelope(col: number, columns: number): number {
  if (columns <= 1) return 1;
  const x = col / (columns - 1) - 0.5;
  return 0.35 + 0.65 * Math.exp(-((x / 0.3) ** 2));
}

function summarize(bars: readonly number[]): { energy: number; peak: number } {
  if (bars.length === 0) return { energy: 0, peak: 0 };
  let sumSq = 0;
  let peak = 0;
  for (const b of bars) {
    sumSq += b * b;
    if (b > peak) peak = b;
  }
  return { energy: Math.sqrt(sumSq / bars.length), peak };
}

export interface AnalyzeOptions {
  /** AudioContext sample rate; sets the Hz width of each FFT bin. */
  readonly sampleRate?: number;
  readonly timestamp?: number;
}

/**
 * Maps `AnalyserNode.getByteFrequencyData` bins to `columns` bar heights in 0..1.
 *
 * Half the columns are log-spaced bands across 85 Hz-4 kHz, mirrored so the lowest (loudest) speech
 * band sits in the centre, then shaped by a bell envelope. Bars rise fast and fall by `smoothing`
 * per frame. A column whose raw level jumps more than the spark threshold above its previous bar emits a spark.
 */
export function analyzeFrequencyBins(
  freqData: Uint8Array,
  columns: number,
  prevBars?: readonly number[],
  smoothing = DEFAULT_DECAY_SMOOTHING,
  options: AnalyzeOptions = {},
): VoiceVisualizerFrame {
  const cols = Math.max(0, Math.floor(columns));
  const sampleRate = options.sampleRate ?? DEFAULT_SAMPLE_RATE;
  const binCount = freqData.length;
  const binHz = sampleRate / (2 * Math.max(binCount, 1));
  const half = Math.ceil(cols / 2);
  const ratio = SPEECH_BAND_HZ.max / SPEECH_BAND_HZ.min;

  const binValue = (bin: number) => (freqData[Math.min(Math.max(bin, 0), binCount - 1)] ?? 0) / 255;

  const bandLevels: number[] = [];
  for (let band = 0; band < half; band += 1) {
    const loHz = SPEECH_BAND_HZ.min * ratio ** (band / half);
    const hiHz = SPEECH_BAND_HZ.min * ratio ** ((band + 1) / half);
    const lo = loHz / binHz;
    const hi = hiHz / binHz;
    let level: number;
    if (binCount === 0) {
      level = 0;
    } else if (hi - lo < 1) {
      // Narrower than a bin: interpolate at the band centre so neighbouring columns differ smoothly.
      const centre = Math.sqrt(lo * hi);
      const i0 = Math.floor(centre);
      level = binValue(i0) + (binValue(i0 + 1) - binValue(i0)) * (centre - i0);
    } else {
      const start = Math.floor(lo);
      const end = Math.max(start + 1, Math.ceil(hi));
      let sum = 0;
      for (let i = start; i < end; i += 1) sum += binValue(i);
      level = sum / (end - start);
    }
    const t = half > 1 ? band / (half - 1) : 0;
    bandLevels.push(level * (1 + HIGH_BAND_BOOST * t));
  }

  const centre = (cols - 1) / 2;
  const bars: number[] = [];
  const sparks: { col: number; intensity: number }[] = [];
  const decay = 1 - clamp01(smoothing);
  for (let col = 0; col < cols; col += 1) {
    const band = Math.min(half - 1, Math.floor(Math.abs(col - centre)));
    const target = clamp01((bandLevels[band] ?? 0) * bellEnvelope(col, cols));
    const prev = clamp01(prevBars?.[col] ?? 0);
    const rate = target > prev ? ATTACK : decay;
    bars.push(clamp01(prev + (target - prev) * rate));
    const jump = target - prev;
    if (jump > SPARK_THRESHOLD) sparks.push({ col, intensity: clamp01(jump / (1 - SPARK_THRESHOLD)) });
  }

  return { bars, ...summarize(bars), sparks, mode: 'listening', timestamp: options.timestamp ?? 0 };
}

/** Travelling shimmer for the `Thinking...` state: two drifting sines under a soft centre bell. */
export function generateThinkingFrame(timeMs: number, columns = DEFAULT_VISUALIZER_COLUMNS): VoiceVisualizerFrame {
  const t = timeMs / 1000;
  const bars: number[] = [];
  for (let col = 0; col < columns; col += 1) {
    const x = columns > 1 ? col / (columns - 1) : 0.5;
    const primary = 0.5 + 0.5 * Math.sin(2 * Math.PI * (x * 1.5 - t * 0.55));
    const secondary = 0.5 + 0.5 * Math.sin(2 * Math.PI * (x * 0.7 + t * 0.23) + 1.3);
    const breathe = 0.85 + 0.15 * Math.sin(2 * Math.PI * t * 0.4);
    bars.push(clamp01((0.12 + 0.38 * primary * (0.55 + 0.45 * secondary)) * bellEnvelope(col, columns) * breathe));
  }
  return { bars, ...summarize(bars), sparks: [], mode: 'thinking', timestamp: timeMs };
}

export function generateIdleFrame(columns = DEFAULT_VISUALIZER_COLUMNS): VoiceVisualizerFrame {
  return { bars: new Array<number>(Math.max(0, columns)).fill(0), energy: 0, peak: 0, sparks: [], mode: 'idle', timestamp: 0 };
}

const SIM_BINS = ANALYSER_FFT_SIZE / 2;
const SIM_FRAME_MS = 1000 / 60;
const SIM_WARMUP_FRAMES = 8;

/** Fake analyser spectrum: ~4.5 Hz syllables, phrase pauses, and three drifting formants. */
function simulatedSpectrum(timeMs: number): Uint8Array {
  const t = timeMs / 1000;
  const phrase = t % 3.4; // 2.8 s of speech, then a 0.6 s pause
  const phraseGate = phrase < 2.8 ? Math.min(1, phrase / 0.15, (2.8 - phrase) / 0.2) : 0;
  const syllable = Math.max(0, Math.sin(2 * Math.PI * 4.5 * t)) ** 0.6;
  const stress = 0.7 + 0.3 * Math.sin(2 * Math.PI * 0.9 * t + 0.8);
  const loudness = phraseGate * syllable * stress;
  const formants = [
    { hz: 550 + 180 * Math.sin(2 * Math.PI * 1.7 * t), width: 260, gain: 1 },
    { hz: 1500 + 400 * Math.sin(2 * Math.PI * 1.1 * t + 2), width: 420, gain: 0.7 },
    { hz: 2600 + 250 * Math.sin(2 * Math.PI * 0.8 * t + 4), width: 520, gain: 0.45 },
  ];
  const binHz = DEFAULT_SAMPLE_RATE / ANALYSER_FFT_SIZE;
  const out = new Uint8Array(SIM_BINS);
  for (let bin = 0; bin < SIM_BINS; bin += 1) {
    const hz = bin * binHz;
    let level = hz >= 85 && hz <= 300 ? 0.55 : 0; // voiced fundamental
    for (const f of formants) level += f.gain * Math.exp(-(((hz - f.hz) / f.width) ** 2));
    out[bin] = Math.round(255 * clamp01(level * loudness));
  }
  return out;
}

/** Deterministic speech-cadence frame for demo mode or when the microphone is unavailable. */
export function generateSimulatedSpeechFrame(timeMs: number, columns = DEFAULT_VISUALIZER_COLUMNS): VoiceVisualizerFrame {
  // Replay a few preceding frames so attack/decay smoothing and spark onsets match a live run.
  let prevBars: readonly number[] | undefined;
  for (let k = SIM_WARMUP_FRAMES; k >= 1; k -= 1) {
    prevBars = analyzeFrequencyBins(simulatedSpectrum(timeMs - k * SIM_FRAME_MS), columns, prevBars).bars;
  }
  return analyzeFrequencyBins(simulatedSpectrum(timeMs), columns, prevBars, DEFAULT_DECAY_SMOOTHING, {
    timestamp: timeMs,
  });
}

// ---------------------------------------------------------------------------
// LED palette
// ---------------------------------------------------------------------------

export interface DotMatrixColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly h: number;
  readonly s: number;
  readonly l: number;
  readonly css: string;
}

const PALETTE_STOPS = {
  // emerald, cyan, amber, coral, magenta, violet, electric blue
  listening: ['#34d399', '#22d3ee', '#fbbf24', '#fb7185', '#e879f9', '#a78bfa', '#3b82f6'],
  // cyan, aqua, periwinkle, violet
  thinking: ['#22d3ee', '#5eead4', '#a5b4fc', '#8b5cf6'],
} as const;

const hexToRgb = (hex: string): [number, number, number] => {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
};

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, Math.round(l * 100)];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [Math.round(h * 60), Math.round(s * 100), Math.round(l * 100)];
}

/** Colour of column `col` along the LED gradient, interpolated in RGB between the mode's stops. */
export function buildDotMatrixPalette(col: number, totalCols: number, mode: 'listening' | 'thinking'): DotMatrixColor {
  const stops = PALETTE_STOPS[mode];
  const x = totalCols > 1 ? clamp01(col / (totalCols - 1)) : 0;
  const pos = x * (stops.length - 1);
  const i = Math.min(Math.floor(pos), stops.length - 2);
  const a = hexToRgb(stops[i]!);
  const b = hexToRgb(stops[i + 1]!);
  const f = pos - i;
  const [r, g, bl] = [0, 1, 2].map((k) => Math.round(a[k]! + (b[k]! - a[k]!) * f)) as [number, number, number];
  const [h, s, l] = rgbToHsl(r, g, bl);
  return { r, g, b: bl, h, s, l, css: `rgb(${r} ${g} ${bl})` };
}

// ---------------------------------------------------------------------------
// Resampling
// ---------------------------------------------------------------------------

/**
 * Resamples mono PCM to 16 kHz. Downsampling averages each output window (a box low-pass that
 * suppresses aliasing); upsampling interpolates linearly. Always returns a new array.
 */
export function resampleTo16kMono(input: Float32Array, sourceSampleRate: number): Float32Array {
  if (!Number.isFinite(sourceSampleRate) || sourceSampleRate <= 0) {
    throw new RangeError(`Invalid source sample rate: ${sourceSampleRate}`);
  }
  if (sourceSampleRate === STT_SAMPLE_RATE) return input.slice();
  const ratio = sourceSampleRate / STT_SAMPLE_RATE;
  const outLength = Math.round(input.length / ratio);
  const out = new Float32Array(outLength);
  if (input.length === 0) return out;

  if (ratio > 1) {
    for (let i = 0; i < outLength; i += 1) {
      const start = Math.floor(i * ratio);
      const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
      let sum = 0;
      for (let j = start; j < end; j += 1) sum += input[j]!;
      out[i] = sum / (end - start);
    }
  } else {
    const last = input.length - 1;
    for (let i = 0; i < outLength; i += 1) {
      const pos = i * ratio;
      const j = Math.min(Math.floor(pos), last);
      const next = Math.min(j + 1, last);
      out[i] = input[j]! + (input[next]! - input[j]!) * (pos - j);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Microphone capture
// ---------------------------------------------------------------------------

const PCM_TAP_NAME = 'pong-pcm-tap';
const PCM_TAP_SOURCE = `
class PongPcmTap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(512); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice(0)); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor('${PCM_TAP_NAME}', PongPcmTap);
`;

export interface VoiceAudioCaptureDeps {
  readonly getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  readonly createAudioContext?: () => AudioContext;
}

/**
 * Microphone -> AnalyserNode (for the waveform) + AudioWorklet PCM tap (for STT).
 * The UI calls `readFrame` once per animation frame and `stop` to get 16 kHz mono audio.
 */
export class VoiceAudioCapture {
  private readonly deps: VoiceAudioCaptureDeps;
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private freqData: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  private prevBars: readonly number[] | undefined;
  private chunks: Float32Array[] = [];
  private sampleCount = 0;
  private starting: Promise<void> | null = null;
  private startGen = 0;

  constructor(deps: VoiceAudioCaptureDeps = {}) {
    this.deps = deps;
  }

  get isActive(): boolean {
    return this.context !== null;
  }

  /** Idempotent: a second call while starting or running resolves with the first. */
  start(externalStream?: MediaStream): Promise<void> {
    if (this.context) return Promise.resolve();
    if (!this.starting) {
      const gen = ++this.startGen;
      this.starting = this.open(gen, externalStream).finally(() => {
        this.starting = null;
      });
    }
    return this.starting;
  }

  private async open(gen: number, externalStream?: MediaStream): Promise<void> {
    const ownsStream = !externalStream;
    const getUserMedia =
      this.deps.getUserMedia ?? ((c: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(c));
    const stream =
      externalStream ??
      (await getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      }));
    if (gen !== this.startGen) {
      if (ownsStream) stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const context = this.deps.createAudioContext?.() ?? new AudioContext();
    try {
      if (context.state === 'suspended' && typeof context.resume === 'function') {
        await context.resume();
      }
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = ANALYSER_FFT_SIZE;
      analyser.smoothingTimeConstant = ANALYSER_SMOOTHING;
      source.connect(analyser);

      const moduleUrl = URL.createObjectURL(new Blob([PCM_TAP_SOURCE], { type: 'text/javascript' }));
      try {
        await context.audioWorklet.addModule(moduleUrl);
      } finally {
        URL.revokeObjectURL(moduleUrl);
      }
      if (gen !== this.startGen) {
        if (ownsStream) stream.getTracks().forEach((track) => track.stop());
        if (context.state !== 'closed') await context.close();
        return;
      }
      const tap = new AudioWorkletNode(context, PCM_TAP_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: 1,
        channelCountMode: 'explicit',
      });
      tap.port.onmessage = (event: MessageEvent<Float32Array>) => {
        this.chunks.push(event.data);
        this.sampleCount += event.data.length;
      };
      source.connect(tap);

      this.freqData = new Uint8Array(analyser.frequencyBinCount);
      this.analyser = analyser;
    } catch (error) {
      if (ownsStream) stream.getTracks().forEach((track) => track.stop());
      await context.close();
      throw error;
    }
    this.stream = ownsStream ? stream : null;
    this.context = context;
    this.chunks = [];
    this.sampleCount = 0;
    this.prevBars = undefined;
  }

  /** Current waveform frame; an idle frame when not capturing. */
  readFrame(timestamp: number, columns = DEFAULT_VISUALIZER_COLUMNS): VoiceVisualizerFrame {
    if (!this.analyser || !this.context) return generateIdleFrame(columns);
    this.analyser.getByteFrequencyData(this.freqData);
    const frame = analyzeFrequencyBins(this.freqData, columns, this.prevBars, undefined, {
      sampleRate: this.context.sampleRate,
      timestamp,
    });
    this.prevBars = frame.bars;
    return frame;
  }

  /** Everything recorded so far as 16 kHz mono, for live partial transcripts. */
  snapshot16k(): Float32Array {
    if (!this.context) return new Float32Array(0);
    const all = new Float32Array(this.sampleCount);
    let offset = 0;
    for (const chunk of this.chunks) {
      all.set(chunk, offset);
      offset += chunk.length;
    }
    return resampleTo16kMono(all, this.context.sampleRate);
  }

  /** Stops the microphone and returns the whole recording as 16 kHz mono PCM. */
  async stop(): Promise<Float32Array> {
    const audio = this.snapshot16k();
    await this.dispose();
    return audio;
  }

  async dispose(): Promise<void> {
    this.startGen += 1;
    const { context, stream } = this;
    this.context = null;
    this.stream = null;
    this.analyser = null;
    this.chunks = [];
    this.sampleCount = 0;
    this.prevBars = undefined;
    stream?.getTracks().forEach((track) => track.stop());
    if (context && context.state !== 'closed') await context.close();
  }
}
