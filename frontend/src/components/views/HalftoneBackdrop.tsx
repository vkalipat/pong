import { useEffect, useRef, useState } from 'react';
import { useCockpit } from '../../lib/cockpitController';
import { HALFTONE_BACKGROUNDS } from '../../data/halftoneBackgrounds';
import type { HalftoneBackground } from '../../types/cockpit';
import '../../styles/extensions.css';

const CROSSFADE_MS = 680;
const pad2 = (n: number) => String(n).padStart(2, '0');

export function sceneLabel(bg: HalftoneBackground): string {
  return `${bg.title}`;
}

const VERT_SRC = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// Real-time 8x8 Bayer ordered-dither shader sampling the active landmark texture with organic
// breathing phase shimmer, pointer-reactive ripple, and smooth crossfade between scenes.
const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uCurr;
uniform sampler2D uPrev;
uniform vec2 uRes;
uniform vec2 uCurrSize;
uniform vec2 uPrevSize;
uniform float uMix;
uniform float uTime;
uniform vec2 uPointer;
uniform float uDpr;

vec2 coverUv(vec2 uv, vec2 imgSize, vec2 viewSize) {
  float viewAspect = viewSize.x / max(1.0, viewSize.y);
  float imgAspect = imgSize.x / max(1.0, imgSize.y);
  vec2 scale = vec2(1.0);
  if (viewAspect > imgAspect) {
    scale.y = imgAspect / viewAspect;
  } else {
    scale.x = viewAspect / imgAspect;
  }
  vec2 centered = (uv - 0.5) * scale + 0.5;
  return vec2(centered.x, 1.0 - centered.y);
}

// Procedural 8x8 Bayer matrix via bit-interleaved recursive ordered dither.
float bayer2(vec2 a) {
  a = floor(a);
  return fract(dot(a, vec2(0.5, a.y * 0.75)));
}
float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }
float bayer8(vec2 a) { return bayer4(0.5 * a) * 0.25 + bayer2(a); }

void main() {
  float cell = max(2.0, floor(2.5 * uDpr));
  vec2 cellCoord = floor(gl_FragCoord.xy / cell);
  vec2 snappedUv = (cellCoord * cell + 0.5 * cell) / uRes;

  // Subtle living drift across the dither field
  vec2 drift = vec2(
    sin(uTime * 0.32 + snappedUv.y * 2.8) * 0.0022,
    cos(uTime * 0.26 + snappedUv.x * 2.4) * 0.0018
  );

  vec2 uvCurr = clamp(coverUv(snappedUv + drift, uCurrSize, uRes), 0.002, 0.998);
  vec2 uvPrev = clamp(coverUv(snappedUv + drift, uPrevSize, uRes), 0.002, 0.998);

  vec3 cCurr = texture(uCurr, uvCurr).rgb;
  vec3 cPrev = texture(uPrev, uvPrev).rgb;
  vec3 col = mix(cPrev, cCurr, smoothstep(0.0, 1.0, uMix));

  // Ordered 8x8 Bayer threshold with breathing luminance wave + pointer ripple
  float threshold = bayer8(cellCoord) - 0.5;
  float wave = sin(uTime * 0.75 + snappedUv.x * 5.6 - snappedUv.y * 3.4) * 0.045
             + cos(uTime * 0.45 + snappedUv.y * 7.2) * 0.025;

  vec2 pDelta = (snappedUv - uPointer) * vec2(uRes.x / max(1.0, uRes.y), 1.0);
  float pDist = length(pDelta);
  float ripple = exp(-pDist * pDist * 9.0) * sin(pDist * 26.0 - uTime * 2.6) * 0.065;

  // Multi-level color dither preserving each landmark's palette while making every pixel tactile
  float levels = 7.0;
  vec3 dithered = floor((col + (threshold + wave + ripple) / levels) * levels + 0.5) / levels;

  // Crisp micro-dot modulation so the ordered Bayer grid reads cleanly even in smooth sky bands
  float luma = dot(dithered, vec3(0.299, 0.587, 0.114));
  float dotMask = mix(0.93, 1.04, step(threshold + wave * 0.6, (luma - 0.42) * 0.9));
  vec3 finalCol = clamp(dithered * dotMask, 0.0, 1.0);

  fragColor = vec4(finalCol, 1.0);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    gl.deleteShader(s);
    return null;
  }
  return s;
}

function makeTexture(gl: WebGL2RenderingContext): WebGLTexture | null {
  const tex = gl.createTexture();
  if (!tex) return null;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  // 1x1 deep teal seed until the image arrives
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([4, 21, 29, 255]));
  return tex;
}

const BAYER4 = [
  0 / 16, 8 / 16, 2 / 16, 10 / 16,
  12 / 16, 4 / 16, 14 / 16, 6 / 16,
  3 / 16, 11 / 16, 1 / 16, 9 / 16,
  15 / 16, 7 / 16, 13 / 16, 5 / 16,
];

function drawFallbackDither(canvas: HTMLCanvasElement, img: HTMLImageElement, phase: number) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = Math.max(1, Math.floor(window.innerWidth / 3));
  const h = Math.max(1, Math.floor(window.innerHeight / 3));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * scale;
  const dh = img.naturalHeight * scale;
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  const frame = ctx.getImageData(0, 0, w, h);
  const data = frame.data;
  const levels = 6;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const idx = (y * w + x) * 4;
      const b = BAYER4[((y & 3) << 2) | (x & 3)]! - 0.5;
      const wave = Math.sin(phase + x * 0.03 - y * 0.02) * 0.06;
      const shift = ((b + wave) / levels) * 255;
      for (let c = 0; c < 3; c += 1) {
        const v = Math.max(0, Math.min(255, data[idx + c]! + shift));
        data[idx + c] = Math.round((v / 255) * levels) * (255 / levels);
      }
    }
  }
  ctx.putImageData(frame, 0, 0);
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Full-viewport live ordered-dither shader backdrop for the active agent's landmark scene. */
export function HalftoneBackdrop() {
  const { vm } = useCockpit();
  const bg = vm.activeBackground;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fallbackCanvasRef = useRef<HTMLCanvasElement>(null);
  const [reduced, setReduced] = useState(prefersReducedMotion);
  const [useFallback, setUseFallback] = useState(false);
  const [glEpoch, setGlEpoch] = useState(0);
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const pointerRef = useRef({ x: 0.6, y: 0.45, tx: 0.6, ty: 0.45 });
  const glStateRef = useRef<{
    gl: WebGL2RenderingContext;
    currTex: WebGLTexture;
    prevTex: WebGLTexture;
    currSize: [number, number];
    prevSize: [number, number];
    mixStart: number;
    hasInitial: boolean;
    currImg: HTMLImageElement | null;
  } | null>(null);
  const currImgRef = useRef<HTMLImageElement | null>(null);
  const scheduleDrawRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty('--pong-sky', bg.skyHex);
    root.setProperty('--pong-horizon', bg.horizonHex);
    root.setProperty('--pong-accent', bg.accentHex);
  }, [bg.skyHex, bg.horizonHex, bg.accentHex]);

  // Kick a redraw (or resume continuous animation) when reduced-motion preference changes without recreating GL resources.
  useEffect(() => {
    scheduleDrawRef.current?.();
  }, [reduced]);

  // Initialize WebGL2 ordered-dither pipeline (or separate 2D fallback canvas) cleanly with full partial-setup cleanup.
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      pointerRef.current.tx = e.clientX / Math.max(1, window.innerWidth);
      pointerRef.current.ty = 1 - e.clientY / Math.max(1, window.innerHeight);
    };
    window.addEventListener('pointermove', onMove, { passive: true });

    if (useFallback) {
      const fbCanvas = fallbackCanvasRef.current;
      let raf = 0;
      const tick2d = (now: number) => {
        raf = 0;
        if (fbCanvas && currImgRef.current?.complete && currImgRef.current.naturalWidth > 0) {
          drawFallbackDither(fbCanvas, currImgRef.current, reducedRef.current ? 0 : now * 0.0012);
        }
        if (!reducedRef.current) raf = requestAnimationFrame(tick2d);
      };
      const kick2d = () => {
        if (!raf) raf = requestAnimationFrame(tick2d);
      };
      scheduleDrawRef.current = kick2d;
      window.addEventListener('resize', kick2d);
      kick2d();
      return () => {
        scheduleDrawRef.current = null;
        cancelAnimationFrame(raf);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('resize', kick2d);
      };
    }

    const canvas = canvasRef.current;
    if (!canvas) {
      window.removeEventListener('pointermove', onMove);
      return;
    }

    const onContextLost = (e: Event) => {
      e.preventDefault();
      glStateRef.current = null;
    };
    const onContextRestored = () => {
      setGlEpoch((n) => n + 1);
    };
    canvas.addEventListener('webglcontextlost', onContextLost);
    canvas.addEventListener('webglcontextrestored', onContextRestored);

    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'low-power' });
    if (!gl) {
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      window.removeEventListener('pointermove', onMove);
      setUseFallback(true);
      return;
    }

    let vs: WebGLShader | null = null;
    let fs: WebGLShader | null = null;
    let prog: WebGLProgram | null = null;
    let vao: WebGLVertexArrayObject | null = null;
    let buf: WebGLBuffer | null = null;
    let currTex: WebGLTexture | null = null;
    let prevTex: WebGLTexture | null = null;

    const cleanupResources = () => {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      if (currTex) gl.deleteTexture(currTex);
      if (prevTex) gl.deleteTexture(prevTex);
      if (buf) gl.deleteBuffer(buf);
      if (vao) gl.deleteVertexArray(vao);
      if (prog) gl.deleteProgram(prog);
      vs = fs = prog = vao = buf = currTex = prevTex = null;
    };

    const failToFallback = () => {
      cleanupResources();
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      window.removeEventListener('pointermove', onMove);
      setUseFallback(true);
    };

    vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    prog = gl.createProgram();
    if (!vs || !fs || !prog) {
      failToFallback();
      return;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    vs = null;
    fs = null;
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      failToFallback();
      return;
    }

    vao = gl.createVertexArray();
    buf = gl.createBuffer();
    if (!vao || !buf) {
      failToFallback();
      return;
    }
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const locPos = gl.getAttribLocation(prog, 'aPos');
    if (locPos < 0) {
      failToFallback();
      return;
    }
    gl.enableVertexAttribArray(locPos);
    gl.vertexAttribPointer(locPos, 2, gl.FLOAT, false, 0, 0);

    currTex = makeTexture(gl);
    prevTex = makeTexture(gl);
    if (!currTex || !prevTex) {
      failToFallback();
      return;
    }

    const uCurr = gl.getUniformLocation(prog, 'uCurr');
    const uPrev = gl.getUniformLocation(prog, 'uPrev');
    const uRes = gl.getUniformLocation(prog, 'uRes');
    const uCurrSize = gl.getUniformLocation(prog, 'uCurrSize');
    const uPrevSize = gl.getUniformLocation(prog, 'uPrevSize');
    const uMix = gl.getUniformLocation(prog, 'uMix');
    const uTime = gl.getUniformLocation(prog, 'uTime');
    const uPointer = gl.getUniformLocation(prog, 'uPointer');
    const uDpr = gl.getUniformLocation(prog, 'uDpr');

    const glState = {
      gl,
      currTex,
      prevTex,
      currSize: [1600, 1000] as [number, number],
      prevSize: [1600, 1000] as [number, number],
      mixStart: 0,
      hasInitial: false,
      currImg: null as HTMLImageElement | null,
    };

    // Restore already-loaded scene image immediately after context loss/restoration.
    const existingImg = currImgRef.current;
    if (existingImg?.complete && existingImg.naturalWidth > 0) {
      const dims: [number, number] = [existingImg.naturalWidth, existingImg.naturalHeight];
      gl.bindTexture(gl.TEXTURE_2D, prevTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, existingImg);
      gl.bindTexture(gl.TEXTURE_2D, currTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, existingImg);
      glState.prevSize = dims;
      glState.currSize = dims;
      glState.currImg = existingImg;
      glState.hasInitial = true;
    }

    glStateRef.current = glState;

    const fit = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(window.innerWidth * dpr));
      const h = Math.max(1, Math.round(window.innerHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
      return { w, h, dpr };
    };

    let raf = 0;
    const activeProg = prog;
    const activeVao = vao;
    const render = (now: number) => {
      raf = 0;
      const st = glStateRef.current;
      if (!st || gl.isContextLost()) return;
      const { w, h, dpr } = fit();
      const ptr = pointerRef.current;
      ptr.x += (ptr.tx - ptr.x) * 0.06;
      ptr.y += (ptr.ty - ptr.y) * 0.06;

      const mixVal = st.mixStart > 0 ? Math.min(1, (now - st.mixStart) / CROSSFADE_MS) : 1;

      gl.useProgram(activeProg);
      gl.bindVertexArray(activeVao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, st.currTex);
      gl.uniform1i(uCurr, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, st.prevTex);
      gl.uniform1i(uPrev, 1);
      gl.uniform2f(uRes, w, h);
      gl.uniform2f(uCurrSize, st.currSize[0], st.currSize[1]);
      gl.uniform2f(uPrevSize, st.prevSize[0], st.prevSize[1]);
      gl.uniform1f(uMix, mixVal);
      gl.uniform1f(uTime, reducedRef.current ? 0 : now * 0.001);
      gl.uniform2f(uPointer, ptr.x, ptr.y);
      gl.uniform1f(uDpr, dpr);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      if (!reducedRef.current || mixVal < 1) {
        raf = requestAnimationFrame(render);
      }
    };

    const kick = () => {
      if (!raf) raf = requestAnimationFrame(render);
    };
    scheduleDrawRef.current = kick;
    window.addEventListener('resize', kick);
    kick();

    return () => {
      scheduleDrawRef.current = null;
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('resize', kick);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      cleanupResources();
      glStateRef.current = null;
    };
  }, [useFallback, glEpoch]);

  // Upload active scene image to WebGL texture and draw immediately (including under reduced motion).
  useEffect(() => {
    let cancelled = false;
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (cancelled) return;
      currImgRef.current = img;
      const st = glStateRef.current;
      if (!st) {
        scheduleDrawRef.current?.();
        return;
      }
      const { gl } = st;
      if (gl.isContextLost()) return;
      if (st.hasInitial && st.currImg && !reducedRef.current) {
        gl.bindTexture(gl.TEXTURE_2D, st.prevTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, st.currImg);
        st.prevSize = [...st.currSize];
        st.mixStart = performance.now();
      } else {
        gl.bindTexture(gl.TEXTURE_2D, st.prevTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        st.prevSize = [img.naturalWidth || 1600, img.naturalHeight || 1000];
        st.mixStart = 0;
        st.hasInitial = true;
      }
      gl.bindTexture(gl.TEXTURE_2D, st.currTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      st.currSize = [img.naturalWidth || 1600, img.naturalHeight || 1000];
      st.currImg = img;
      scheduleDrawRef.current?.();
    };
    img.src = bg.src;
    return () => {
      cancelled = true;
    };
  }, [bg.src]);

  return (
    <div className="backdrop-stage" aria-hidden="true">
      {useFallback ? (
        <canvas key="2d" ref={fallbackCanvasRef} className="backdrop-canvas" />
      ) : (
        <canvas key="gl" ref={canvasRef} className="backdrop-canvas" />
      )}
      <div className="backdrop-vignette" />
    </div>
  );
}

/** Minimal scene swatch button that opens the 80-scene dither gallery. */
export function HalftoneSceneChip() {
  const { controller, vm } = useCockpit();
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const session = vm.activeSession;
  const usedBy = new Map(vm.state.sessions.map((s) => [s.backgroundIndex, s.displayTitle ?? s.name]));

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setOpen(false);
      chipRef.current?.focus();
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (drawerRef.current?.contains(target) || chipRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [open]);

  return (
    <div className="scene-chip-wrap">
      <button
        ref={chipRef}
        className="scene-chip"
        type="button"
        aria-expanded={open}
        aria-label={`Choose dither scene, ${vm.activeBackground.title}`}
        onClick={() => setOpen((o) => !o)}
        title={vm.activeBackground.title}
      >
        <span
          className="scene-swatch"
          style={{ background: `linear-gradient(180deg, ${vm.activeBackground.skyHex}, ${vm.activeBackground.horizonHex})` }}
        />
      </button>
      {open && (
        <div ref={drawerRef} className="scene-drawer" role="dialog" aria-label="Dither scene gallery">
          <div className="panel-top">
            <span className="panel-title-wrap">Scenes</span>
            <span className="mono-val">{vm.activeBackground.title}</span>
          </div>
          <div className="scene-grid">
            {HALFTONE_BACKGROUNDS.map((b) => {
              const owner = usedBy.get(b.index);
              const selected = b.index === vm.activeBackground.index;
              return (
                <button
                  key={b.index}
                  type="button"
                  className={`scene-thumb${selected ? ' selected' : ''}`}
                  title={`${b.title}${owner ? ` · ${owner}` : ''}`}
                  disabled={!session}
                  onClick={() => session && controller.setSessionBackground(session.id, b.index)}
                >
                  <img src={b.src} alt={b.title} loading="lazy" />
                  <span className="scene-thumb-index">{pad2(b.index)}</span>
                  {owner && !selected && <span className="scene-thumb-used" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
