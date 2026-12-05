import { useEffect, useRef, useState } from 'react';
import { useCockpit } from '../../lib/cockpitController';
import { HALFTONE_BACKGROUNDS } from '../../data/halftoneBackgrounds';
import type { HalftoneBackground } from '../../types/cockpit';
import '../../styles/extensions.css';

const FADE_MS = 700;
const pad2 = (n: number) => String(n).padStart(2, '0');

export function sceneLabel(bg: HalftoneBackground): string {
  return `#${pad2(bg.index)}/${HALFTONE_BACKGROUNDS.length} · ${bg.title}`;
}

/** Halftone scene that fills the chat window (absolute, inset 0); crossfades on agent switch. */
export function HalftoneBackdrop() {
  const { vm } = useCockpit();
  const bg = vm.activeBackground;
  const [previous, setPrevious] = useState<HalftoneBackground | null>(null);
  const [current, setCurrent] = useState(bg);

  if (bg.src !== current.src) {
    setPrevious(current);
    setCurrent(bg);
  }

  useEffect(() => {
    if (!previous) return;
    const t = window.setTimeout(() => setPrevious(null), FADE_MS);
    return () => window.clearTimeout(t);
  }, [previous]);

  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty('--pong-sky', bg.skyHex);
    root.setProperty('--pong-horizon', bg.horizonHex);
    root.setProperty('--pong-accent', bg.accentHex);
  }, [bg.skyHex, bg.horizonHex, bg.accentHex]);

  return (
    <div className="backdrop-stage" aria-hidden="true">
      {previous && <img key={previous.src} className="backdrop-img" src={previous.src} alt="" />}
      <img
        key={current.src}
        className={previous ? 'backdrop-img is-entering' : 'backdrop-img'}
        src={current.src}
        alt={current.description}
      />
      <div className="backdrop-vignette" />
    </div>
  );
}

/** `#01/80 · Eiffel Tower` pill that opens a gallery of all 80 scenes for the active session. */
export function HalftoneSceneChip() {
  const { controller, vm } = useCockpit();
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const session = vm.activeSession;
  const usedBy = new Map(vm.state.sessions.map((s) => [s.backgroundIndex, s.name]));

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
        aria-label={`Choose scene, ${vm.activeBackground.title} (${pad2(vm.activeBackground.index)} of ${HALFTONE_BACKGROUNDS.length})`}
        onClick={() => setOpen((o) => !o)}
        title={vm.activeBackground.description}
      >
        <span
          className="scene-swatch"
          style={{ background: `linear-gradient(180deg, ${vm.activeBackground.skyHex}, ${vm.activeBackground.horizonHex})` }}
        />
        <span>{pad2(vm.activeBackground.index)}/{HALFTONE_BACKGROUNDS.length}</span>
      </button>
      {open && (
        <div ref={drawerRef} className="scene-drawer" role="dialog" aria-label="Halftone scene gallery">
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
                  title={`${sceneLabel(b)}${owner ? ` · used by ${owner}` : ''}`}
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
