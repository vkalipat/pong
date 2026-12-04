import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANALYSER_FFT_SIZE,
  ANALYSER_SMOOTHING,
  DEFAULT_VISUALIZER_COLUMNS,
  VoiceAudioCapture,
  analyzeFrequencyBins,
  buildDotMatrixPalette,
  generateIdleFrame,
  generateSimulatedSpeechFrame,
  generateThinkingFrame,
  resampleTo16kMono,
} from './voiceEngine';

const BINS = ANALYSER_FFT_SIZE / 2;
const flat = (level: number) => new Uint8Array(BINS).fill(level);
const isSymmetric = (bars: readonly number[]) =>
  bars.every((b, i) => Math.abs(b - bars[bars.length - 1 - i]!) < 1e-12);

describe('analyzeFrequencyBins', () => {
  it('returns a zeroed frame for silence', () => {
    const frame = analyzeFrequencyBins(flat(0), 48);
    expect(frame.bars).toHaveLength(48);
    expect(frame.bars.every((b) => b === 0)).toBe(true);
    expect(frame.energy).toBe(0);
    expect(frame.peak).toBe(0);
    expect(frame.sparks).toEqual([]);
    expect(frame.mode).toBe('listening');
  });

  it('produces symmetric bars in 0..1 that peak toward the centre', () => {
    const frame = analyzeFrequencyBins(flat(255), 48, new Array(48).fill(1));
    expect(isSymmetric(frame.bars)).toBe(true);
    expect(frame.bars.every((b) => b >= 0 && b <= 1)).toBe(true);
    expect(frame.bars[23]!).toBeGreaterThan(frame.bars[0]!);
    expect(frame.peak).toBeCloseTo(Math.max(...frame.bars));
    const odd = analyzeFrequencyBins(flat(120), 7);
    expect(odd.bars).toHaveLength(7);
    expect(isSymmetric(odd.bars)).toBe(true);
  });

  it('puts low-frequency energy in the centre and high-frequency energy at the edges', () => {
    const low = new Uint8Array(BINS);
    low[0] = 255;
    low[1] = 255; // <= 187.5 Hz at 48 kHz
    const lowFrame = analyzeFrequencyBins(low, 48);
    expect(lowFrame.bars[23]!).toBeGreaterThan(0.2);
    expect(lowFrame.bars[0]).toBe(0);

    const high = new Uint8Array(BINS);
    for (let i = 18; i <= 21; i += 1) high[i] = 255; // ~3.4-3.9 kHz
    const highFrame = analyzeFrequencyBins(high, 48);
    expect(highFrame.bars[0]!).toBeGreaterThan(0.1);
    expect(highFrame.bars[23]).toBe(0);
  });

  it('ignores energy outside the 85 Hz-4 kHz speech band', () => {
    const outside = new Uint8Array(BINS);
    for (let i = 24; i < BINS; i += 1) outside[i] = 255; // >= 4.5 kHz
    expect(analyzeFrequencyBins(outside, 48).peak).toBe(0);
  });

  it('uses the sample rate to place bins', () => {
    const data = new Uint8Array(BINS);
    data[4] = 255; // 750 Hz at 48 kHz, 4 kHz at 256 kHz
    const at48k = analyzeFrequencyBins(data, 48, undefined, 0.8, { sampleRate: 48000 });
    const at8k = analyzeFrequencyBins(data, 48, undefined, 0.8, { sampleRate: 8000 });
    expect(at48k.bars).not.toEqual(at8k.bars);
  });

  it('attacks quickly and decays by the smoothing factor', () => {
    const prev = new Array<number>(48).fill(0.5);
    const decayed = analyzeFrequencyBins(flat(0), 48, prev, 0.8);
    decayed.bars.forEach((b) => expect(b).toBeCloseTo(0.4));
    const held = analyzeFrequencyBins(flat(0), 48, prev, 1);
    held.bars.forEach((b) => expect(b).toBeCloseTo(0.5));

    let bars: readonly number[] = new Array<number>(48).fill(0);
    const target = analyzeFrequencyBins(flat(200), 48, new Array<number>(48).fill(1), 0).bars;
    for (let i = 0; i < 4; i += 1) bars = analyzeFrequencyBins(flat(200), 48, bars).bars;
    bars.forEach((b, i) => expect(b).toBeGreaterThan(0.95 * target[i]!));
  });

  it('emits sparks on sudden transients but not on steady sound', () => {
    const onset = analyzeFrequencyBins(flat(255), 48, new Array<number>(48).fill(0));
    expect(onset.sparks.length).toBeGreaterThan(0);
    onset.sparks.forEach((s) => {
      expect(s.col).toBeGreaterThanOrEqual(0);
      expect(s.col).toBeLessThan(48);
      expect(s.intensity).toBeGreaterThan(0);
      expect(s.intensity).toBeLessThanOrEqual(1);
    });
    let bars: readonly number[] | undefined;
    for (let i = 0; i < 20; i += 1) bars = analyzeFrequencyBins(flat(255), 48, bars).bars;
    expect(analyzeFrequencyBins(flat(255), 48, bars).sparks).toEqual([]);
  });

  it('reports RMS energy of the bars', () => {
    const frame = analyzeFrequencyBins(flat(180), 48);
    const rms = Math.sqrt(frame.bars.reduce((s, b) => s + b * b, 0) / frame.bars.length);
    expect(frame.energy).toBeCloseTo(rms);
  });

  it('handles empty input and zero columns', () => {
    expect(analyzeFrequencyBins(new Uint8Array(0), 8).bars).toEqual(new Array(8).fill(0));
    expect(analyzeFrequencyBins(flat(100), 0).bars).toEqual([]);
  });
});

describe('generated frames', () => {
  it('idle frame is flat zero', () => {
    const frame = generateIdleFrame();
    expect(frame.bars).toHaveLength(DEFAULT_VISUALIZER_COLUMNS);
    expect(frame.bars.every((b) => b === 0)).toBe(true);
    expect(frame.mode).toBe('idle');
    expect(generateIdleFrame(10).bars).toHaveLength(10);
  });

  it('thinking frame shimmers smoothly and travels over time', () => {
    const a = generateThinkingFrame(1000);
    const b = generateThinkingFrame(1016);
    const c = generateThinkingFrame(1600);
    expect(a.mode).toBe('thinking');
    expect(a.bars).toHaveLength(DEFAULT_VISUALIZER_COLUMNS);
    expect(a.sparks).toEqual([]);
    expect(a.bars.every((v) => v > 0 && v <= 1)).toBe(true);
    a.bars.forEach((v, i) => expect(Math.abs(v - b.bars[i]!)).toBeLessThan(0.03));
    const moved = a.bars.reduce((s, v, i) => s + Math.abs(v - c.bars[i]!), 0);
    expect(moved).toBeGreaterThan(1);
  });

  it('simulated speech is deterministic, has cadence, and sparks on syllables', () => {
    expect(generateSimulatedSpeechFrame(1234)).toEqual(generateSimulatedSpeechFrame(1234));
    const pause = generateSimulatedSpeechFrame(3100); // inside the 2.8-3.4 s pause
    expect(pause.peak).toBe(0);
    const frames = Array.from({ length: 204 }, (_, i) => generateSimulatedSpeechFrame(i * (1000 / 60), 32));
    expect(Math.max(...frames.map((f) => f.energy))).toBeGreaterThan(0.2);
    expect(frames.some((f) => f.sparks.length > 0)).toBe(true);
    expect(frames.every((f) => f.bars.length === 32 && f.bars.every((b) => b >= 0 && b <= 1))).toBe(true);
  });
});

describe('buildDotMatrixPalette', () => {
  it('runs from emerald to electric blue while listening', () => {
    expect(buildDotMatrixPalette(0, 48, 'listening').css).toBe('rgb(52 211 153)');
    expect(buildDotMatrixPalette(47, 48, 'listening').css).toBe('rgb(59 130 246)');
  });

  it('runs from cyan to violet while thinking', () => {
    expect(buildDotMatrixPalette(0, 48, 'thinking').css).toBe('rgb(34 211 238)');
    expect(buildDotMatrixPalette(47, 48, 'thinking').css).toBe('rgb(139 92 246)');
  });

  it('returns valid RGB and HSL for every column and clamps out-of-range input', () => {
    for (let col = 0; col < 48; col += 1) {
      const c = buildDotMatrixPalette(col, 48, 'listening');
      for (const v of [c.r, c.g, c.b]) expect(v).toBeGreaterThanOrEqual(0);
      for (const v of [c.r, c.g, c.b]) expect(v).toBeLessThanOrEqual(255);
      expect(c.h).toBeGreaterThanOrEqual(0);
      expect(c.h).toBeLessThan(360);
      expect(c.s).toBeLessThanOrEqual(100);
    }
    expect(buildDotMatrixPalette(-5, 48, 'listening')).toEqual(buildDotMatrixPalette(0, 48, 'listening'));
    expect(buildDotMatrixPalette(99, 48, 'thinking')).toEqual(buildDotMatrixPalette(47, 48, 'thinking'));
    expect(buildDotMatrixPalette(0, 1, 'thinking').css).toBe('rgb(34 211 238)');
  });
});

describe('resampleTo16kMono', () => {
  const sine = (hz: number, rate: number, seconds: number) =>
    Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => Math.sin((2 * Math.PI * hz * i) / rate));
  const zeroCrossings = (x: Float32Array) => {
    let n = 0;
    for (let i = 1; i < x.length; i += 1) if ((x[i - 1]! < 0) !== (x[i]! < 0)) n += 1;
    return n;
  };
  const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

  it('returns a copy at 16 kHz', () => {
    const input = Float32Array.from([0.1, -0.2, 0.3]);
    const out = resampleTo16kMono(input, 16000);
    expect(Array.from(out)).toEqual(Array.from(input));
    expect(out).not.toBe(input);
  });

  it('produces the right length for common rates', () => {
    expect(resampleTo16kMono(new Float32Array(48000), 48000)).toHaveLength(16000);
    expect(resampleTo16kMono(new Float32Array(44100), 44100)).toHaveLength(16000);
    expect(resampleTo16kMono(new Float32Array(8000), 8000)).toHaveLength(16000);
    expect(resampleTo16kMono(new Float32Array(0), 48000)).toHaveLength(0);
  });

  it('preserves DC level', () => {
    const out = resampleTo16kMono(new Float32Array(4410).fill(0.25), 44100);
    out.forEach((v) => expect(v).toBeCloseTo(0.25, 6));
  });

  it('preserves the pitch of an in-band tone', () => {
    for (const rate of [48000, 44100, 22050, 8000]) {
      const out = resampleTo16kMono(sine(440, rate, 1), rate);
      expect(Math.abs(zeroCrossings(out) - 880)).toBeLessThanOrEqual(2);
      expect(rms(out)).toBeGreaterThan(0.65);
    }
  });

  it('attenuates tones above the 8 kHz Nyquist limit when downsampling', () => {
    const out = resampleTo16kMono(sine(12000, 48000, 0.5), 48000);
    expect(rms(out)).toBeLessThan(0.4 * rms(sine(12000, 48000, 0.5)));
  });

  it('interpolates linearly when upsampling', () => {
    const out = resampleTo16kMono(Float32Array.from([0, 1, 0, -1]), 8000);
    expect(Array.from(out)).toEqual([0, 0.5, 1, 0.5, 0, -0.5, -1, -1]);
  });

  it('rejects invalid sample rates', () => {
    expect(() => resampleTo16kMono(new Float32Array(4), 0)).toThrow(RangeError);
    expect(() => resampleTo16kMono(new Float32Array(4), Number.NaN)).toThrow(RangeError);
  });
});

describe('VoiceAudioCapture', () => {
  afterEach(() => vi.unstubAllGlobals());

  function fakeAudio() {
    const nodes: { port: { onmessage: ((e: { data: Float32Array }) => void) | null }; options: unknown }[] = [];
    vi.stubGlobal(
      'AudioWorkletNode',
      class {
        port = { onmessage: null };
        constructor(_ctx: unknown, _name: string, public options: unknown) {
          nodes.push(this);
        }
      },
    );
    const analyser = {
      fftSize: 2048,
      smoothingTimeConstant: 0,
      frequencyBinCount: BINS,
      getByteFrequencyData: (arr: Uint8Array) => arr.fill(200),
    };
    const source = { connect: vi.fn() };
    const context = {
      sampleRate: 48000,
      state: 'running',
      createMediaStreamSource: vi.fn(() => source),
      createAnalyser: () => analyser,
      audioWorklet: { addModule: vi.fn(async () => {}) },
      close: vi.fn(async () => {
        context.state = 'closed';
      }),
    };
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] };
    const getUserMedia = vi.fn(async () => stream as unknown as MediaStream);
    const capture = new VoiceAudioCapture({
      getUserMedia,
      createAudioContext: () => context as unknown as AudioContext,
    });
    return { capture, nodes, analyser, source, context, track, getUserMedia };
  }

  it('wires the analyser and returns 16 kHz mono PCM on stop', async () => {
    const { capture, nodes, analyser, source, context, track, getUserMedia } = fakeAudio();
    expect(capture.readFrame(0).mode).toBe('idle');

    await Promise.all([capture.start(), capture.start()]);
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: expect.any(Object) }));
    expect(analyser.fftSize).toBe(256);
    expect(analyser.smoothingTimeConstant).toBe(ANALYSER_SMOOTHING);
    expect(context.audioWorklet.addModule).toHaveBeenCalledOnce();
    expect(source.connect).toHaveBeenCalledTimes(2);
    expect(nodes).toHaveLength(1);
    expect(capture.isActive).toBe(true);

    const frame = capture.readFrame(16);
    expect(frame.mode).toBe('listening');
    expect(frame.peak).toBeGreaterThan(0);

    nodes[0]!.port.onmessage!({ data: new Float32Array(2400).fill(0.5) });
    nodes[0]!.port.onmessage!({ data: new Float32Array(2400).fill(0.5) });
    expect(capture.snapshot16k()).toHaveLength(1600);

    const audio = await capture.stop();
    expect(audio).toHaveLength(1600);
    audio.forEach((v) => expect(v).toBeCloseTo(0.5));
    expect(track.stop).toHaveBeenCalled();
    expect(context.close).toHaveBeenCalled();
    expect(capture.isActive).toBe(false);
  });

  it('releases the microphone if graph setup fails', async () => {
    const { capture, context, track } = fakeAudio();
    context.audioWorklet.addModule.mockRejectedValueOnce(new Error('no worklet'));
    await expect(capture.start()).rejects.toThrow('no worklet');
    expect(track.stop).toHaveBeenCalled();
    expect(context.close).toHaveBeenCalled();
    expect(capture.isActive).toBe(false);
  });
});
