// Full-viewport high-clarity native-resolution landmark dither backdrop (zero cursor glow)
// plus the 80-scene LandmarkScenePicker with 4px pixel-grid tile reveal.
import { useEffect, useRef, useState } from 'react';
import { usePong } from '../../lib/pongController';
import { HALFTONE_BACKGROUNDS } from '../../data/halftoneBackgrounds';
import type { HalftoneBackground } from '../../types/pong';
import { PixelGridPopover } from '../widgets/PixelGridPopover';
import '../../styles/extensions.css';

const CROSSFADE_MS = 640;
const pad2 = (n: number) => String(n).padStart(2, '0');

export function sceneLabel(bg: HalftoneBackground): string {
  return bg.title;
}

const VERT_SRC = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// Crisp native-Retina halftone shader with subtle 5-tap unsharp clarity boost and fine living
// 8x8 Bayer ordered-dither luminance shimmer. Zero cursor glow and zero mosaic downsampling.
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

vec3 sampleCrisp(sampler2D tex, vec2 uv, vec2 texSize) {
  vec2 px = 1.0 / max(texSize, vec2(1.0));
  vec3 c = texture(tex, uv).rgb;
  vec3 blur = (
    texture(tex, uv + vec2(px.x, 0.0)).rgb +
    texture(tex, uv - vec2(px.x, 0.0)).rgb +
    texture(tex, uv + vec2(0.0, px.y)).rgb +
    texture(tex, uv - vec2(0.0, px.y)).rgb
  ) * 0.25;
  return clamp(c + (c - blur) * 0.34, 0.0, 1.0);
}

float bayer2(vec2 a) {
  a = floor(a);
  return fract(dot(a, vec2(0.5, a.y * 0.75)));
}
float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }
float bayer8(vec2 a) { return bayer4(0.5 * a) * 0.25 + bayer2(a); }

void main() {
  vec2 uvCurr = clamp(coverUv(vUv, uCurrSize, uRes), 0.001, 0.999);
  vec2 uvPrev = clamp(coverUv(vUv, uPrevSize, uRes), 0.001, 0.999);

  vec3 cCurr = sampleCrisp(uCurr, uvCurr, uCurrSize);
  vec3 cPrev = sampleCrisp(uPrev, uvPrev, uPrevSize);
  vec3 col = mix(cPrev, cCurr, smoothstep(0.0, 1.0, uMix));

  // Fine native-pixel 8x8 Bayer ordered-dither shimmer (modulo 8 preserves full Retina clarity)
  float bayer = bayer8(mod(floor(gl_FragCoord.xy), 8.0)) - 0.5;
  float wave = sin(uTime * 0.65 + vUv.x * 4.8 - vUv.y * 3.0) * 0.015
             + cos(uTime * 0.38 + vUv.y * 5.8) * 0.010;

  vec3 finalCol = clamp(col + vec3((bayer * 0.036) + wave * 0.7), 0.0, 1.0);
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
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([4, 21, 29, 255]));
  return tex;
}

function drawFallbackBackdrop(canvas: HTMLCanvasElement, img: HTMLImageElement) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(window.innerWidth * dpr));
  const h = Math.max(1, Math.round(window.innerHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * scale;
  const dh = img.naturalHeight * scale;
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function LandmarkBackdrop() {
  const { vm } = usePong();
  const bg = vm.activeBackground;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fallbackCanvasRef = useRef<HTMLCanvasElement>(null);
  const [reduced, setReduced] = useState(prefersReducedMotion);
  const [useFallback, setUseFallback] = useState(false);
  const [glEpoch, setGlEpoch] = useState(0);
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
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

  useEffect(() => {
    scheduleDrawRef.current?.();
  }, [reduced]);

  useEffect(() => {
    if (useFallback) {
      const fbCanvas = fallbackCanvasRef.current;
      const paint2d = () => {
        if (fbCanvas && currImgRef.current?.complete && currImgRef.current.naturalWidth > 0) {
          drawFallbackBackdrop(fbCanvas, currImgRef.current);
        }
      };
      scheduleDrawRef.current = paint2d;
      window.addEventListener('resize', paint2d);
      paint2d();
      return () => {
        scheduleDrawRef.current = null;
        window.removeEventListener('resize', paint2d);
      };
    }

    const canvas = canvasRef.current;
    if (!canvas) return;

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

    const glState = {
      gl,
      currTex,
      prevTex,
      currSize: [1200, 675] as [number, number],
      prevSize: [1200, 675] as [number, number],
      mixStart: 0,
      hasInitial: false,
      currImg: null as HTMLImageElement | null,
    };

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
      const { w, h } = fit();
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
      window.removeEventListener('resize', kick);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      cleanupResources();
      glStateRef.current = null;
    };
  }, [useFallback, glEpoch]);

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
        st.prevSize = [img.naturalWidth || 1200, img.naturalHeight || 675];
        st.mixStart = 0;
        st.hasInitial = true;
      }
      gl.bindTexture(gl.TEXTURE_2D, st.currTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      st.currSize = [img.naturalWidth || 1200, img.naturalHeight || 675];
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
    </div>
  );
}

/** Circular landmark swatch button opening the 80-scene gallery with 4px pixel-grid reveal. */
export function LandmarkScenePicker() {
  const { controller, vm } = usePong();
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLButtonElement>(null);
  const session = vm.activeSession;
  const usedBy = new Map(vm.state.sessions.map((s) => [s.backgroundIndex, s.displayTitle ?? s.name]));

  return (
    <div className="scene-chip-wrap">
      <button
        ref={chipRef}
        className="scene-chip"
        type="button"
        aria-expanded={open}
        aria-label={`Choose landmark scene, ${vm.activeBackground.title}`}
        onClick={() => setOpen((o) => !o)}
        title={vm.activeBackground.title}
      >
        <span
          className="scene-swatch"
          style={{ background: `linear-gradient(180deg, ${vm.activeBackground.skyHex}, ${vm.activeBackground.horizonHex})` }}
        />
      </button>
      <PixelGridPopover
        open={open}
        anchor={chipRef.current}
        menuKey="scene-gallery"
        label="Landmark scenes"
        role="dialog"
        className="scene-drawer"
        align="right"
        preferredPlacement="below"
        onClose={(returnFocus) => {
          setOpen(false);
          if (returnFocus) chipRef.current?.focus();
        }}
      >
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
                data-sky={b.skyHex}
                data-horizon={b.horizonHex}
                title={`${b.title}${owner ? ` · ${owner}` : ''}`}
                disabled={!session}
                onClick={() => session && void controller.updateSession(session.id, { backgroundIndex: b.index })}
              >
                <img src={b.src} alt={b.title} loading={b.index <= 18 ? 'eager' : 'lazy'} />
                <span className="scene-thumb-index">{pad2(b.index)}</span>
                {owner && !selected && <span className="scene-thumb-used" />}
              </button>
            );
          })}
        </div>
      </PixelGridPopover>
    </div>
  );
}
