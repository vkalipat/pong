import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Liquid } from 'liquid-gooey';
import {
  CockpitControllerContext,
  createCockpitController,
  useCockpit,
  type CockpitController,
} from './lib/cockpitController';
import {
  BrowserPane,
  CommandTPicker,
  CrewsView,
  DiffPane,
  HalftoneBackdrop,
  NeedsYouView,
  SessionSidebar,
  TerminalPane,
  TopBar,
  TrailView,
  type WorkspaceTab,
  type WorkspaceTabKind,
} from './components/views';
import {
  NewAgentModal,
  OrgSetupModal,
  SlackAgentsModal,
} from './components/modals';
import {
  CallsProgressRail,
  EffortSlider,
  UsageContextChart,
  VoiceComposer,
} from './components/widgets';

type ActiveModal = 'org' | 'slack' | 'new-agent' | null;
type InspectorFilter = 'all' | 'calls' | 'context';

const INSPECTOR_FILTERS: readonly { readonly id: InspectorFilter; readonly label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'calls', label: 'Calls' },
  { id: 'context', label: 'Context' },
];

const INITIAL_TABS: readonly WorkspaceTab[] = [{ id: 'tab-agent', kind: 'agent', label: 'Agent' }];
const LEFT_MIN = 188;
const LEFT_MAX = 380;
const RIGHT_MIN = 332;
const RIGHT_MAX = 540;
const CENTER_MIN = 360;
const NARROW_BP = 900;

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function CockpitShell() {
  const { vm } = useCockpit();
  const [openModal, setOpenModal] = useState<ActiveModal>(null);
  const [cmdTOpen, setCmdTOpen] = useState(false);
  const [filter, setFilter] = useState<InspectorFilter>('all');

  // Workspace tabs (Command-T adds Agent / Terminal / Diff / Browser)
  const [tabs, setTabs] = useState<readonly WorkspaceTab[]>(INITIAL_TABS);
  const [activeTabId, setActiveTabId] = useState<string>('tab-agent');
  const tabSeqRef = useRef(1);

  // Resizable & collapsible left and right frosted sidebars
  const [viewportW, setViewportW] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1440));
  const [leftWidth, setLeftWidth] = useState(248);
  const [rightWidth, setRightWidth] = useState(404);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [draggingSide, setDraggingSide] = useState<'left' | 'right' | null>(null);

  useEffect(() => {
    const onResize = () => setViewportW(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const isNarrow = viewportW <= NARROW_BP;
  const maxLeftForViewport = Math.max(
    LEFT_MIN,
    Math.min(LEFT_MAX, viewportW - (rightOpen ? Math.min(rightWidth, RIGHT_MIN) : 0) - CENTER_MIN),
  );
  const maxRightForViewport = Math.max(
    RIGHT_MIN,
    Math.min(RIGHT_MAX, viewportW - (leftOpen ? Math.min(leftWidth, LEFT_MIN) : 0) - CENTER_MIN),
  );
  // Reserve at least CENTER_MIN px for the center workspace on desktop viewports.
  const effLeft = clamp(leftWidth, LEFT_MIN, maxLeftForViewport);
  const effRight = clamp(
    rightWidth,
    RIGHT_MIN,
    Math.max(RIGHT_MIN, Math.min(RIGHT_MAX, viewportW - (leftOpen ? effLeft : 0) - CENTER_MIN)),
  );
  const showLeft = isNarrow || leftOpen;
  const showRight = isNarrow || rightOpen;

  // Liquid moving-droplet pill measurement for inspector filter tabs
  const filterWrapRef = useRef<HTMLDivElement>(null);
  const [filterPill, setFilterPill] = useState<{ left: number; top: number; width: number; height: number }>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });

  useEffect(() => {
    const wrap = filterWrapRef.current;
    const measure = () => {
      const btn = wrap?.querySelector<HTMLButtonElement>(`[data-filter="${filter}"]`);
      if (!wrap || !btn) return;
      setFilterPill({ left: btn.offsetLeft, top: btn.offsetTop, width: btn.offsetWidth, height: btn.offsetHeight });
    };
    measure();
    const ro = wrap ? new ResizeObserver(measure) : null;
    if (wrap) ro?.observe(wrap);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [filter, rightWidth, rightOpen]);

  const openOrFocusTab = useCallback((kind: WorkspaceTabKind) => {
    setCmdTOpen(false);
    if (kind === 'agent') {
      setActiveTabId('tab-agent');
      return;
    }
    const existing = tabs.find((t) => t.kind === kind);
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }
    const nextId = `tab-${kind}-${++tabSeqRef.current}`;
    const label = kind === 'terminal' ? 'Terminal' : kind === 'diff' ? 'Diff' : 'Browser';
    setTabs((prev) => [...prev, { id: nextId, kind, label }]);
    setActiveTabId(nextId);
  }, [tabs]);

  const closeTab = useCallback((id: string) => {
    if (id === 'tab-agent') return;
    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== id);
      if (activeTabId === id) {
        setActiveTabId(next[next.length - 1]?.id ?? 'tab-agent');
      }
      return next;
    });
  }, [activeTabId]);

  // Global shortcuts: Command+T (or Alt+T fallback) opens tab launcher; C opens New Agent.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey || e.altKey) && !e.shiftKey && key === 't') {
        if (e.repeat) return;
        if (openModal) return;
        if (isTypingTarget(e.target) && !cmdTOpen) return;
        e.preventDefault();
        setCmdTOpen((o) => !o);
        return;
      }
      if (openModal || cmdTOpen) return;
      if (key === 'c' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (isTypingTarget(e.target)) return;
        if (document.querySelector('[role="dialog"], [role="menu"]')) return;
        e.preventDefault();
        setOpenModal('new-agent');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openModal, cmdTOpen]);

  const startResize = (side: 'left' | 'right') => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    setDraggingSide(side);
    const startX = e.clientX;
    const startWidth = side === 'left' ? effLeft : effRight;
    if (side === 'left' && !leftOpen) setLeftOpen(true);
    if (side === 'right' && !rightOpen) setRightOpen(true);

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const vw = window.innerWidth;
      if (side === 'left') {
        const next = startWidth + dx;
        if (next < 120) {
          setLeftOpen(false);
        } else {
          const bound = Math.max(LEFT_MIN, Math.min(LEFT_MAX, vw - (rightOpen ? effRight : 0) - CENTER_MIN));
          setLeftOpen(true);
          setLeftWidth(clamp(next, LEFT_MIN, bound));
        }
      } else {
        const next = startWidth - dx;
        if (next < 210) {
          setRightOpen(false);
        } else {
          const bound = Math.max(RIGHT_MIN, Math.min(RIGHT_MAX, vw - (leftOpen ? effLeft : 0) - CENTER_MIN));
          setRightOpen(true);
          setRightWidth(clamp(next, RIGHT_MIN, bound));
        }
      }
    };
    const onUp = () => {
      setDraggingSide(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const onSplitterKeyDown = (side: 'left' | 'right') => (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const step = e.shiftKey ? 64 : 24;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (side === 'left') setLeftOpen((o) => !o);
      else setRightOpen((o) => !o);
      return;
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const dir = e.key === 'ArrowRight' ? 1 : -1;
    if (side === 'left') {
      setLeftOpen(true);
      setLeftWidth((w) => clamp(w + dir * step, LEFT_MIN, maxLeftForViewport));
    } else {
      setRightOpen(true);
      setRightWidth((w) => clamp(w - dir * step, RIGHT_MIN, maxRightForViewport));
    }
  };

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0]!;
  const gridCols = `${leftOpen ? `${effLeft}px` : '0px'} minmax(0, 1fr) ${rightOpen ? `${effRight}px` : '0px'}`;

  return (
    <div
      className={`hl-tray${draggingSide ? ' is-resizing' : ''}`}
      style={{ gridTemplateColumns: gridCols }}
    >
      <HalftoneBackdrop />

      <div className={`hl-pane-slot left${showLeft ? '' : ' is-collapsed'}`}>
        {showLeft && (
          <SessionSidebar
            onOpenNewAgent={() => setOpenModal('new-agent')}
            onOpenOrgModal={() => setOpenModal('org')}
            onOpenSlackModal={() => setOpenModal('slack')}
          />
        )}
        <div
          className={`hl-splitter left${draggingSide === 'left' ? ' is-active' : ''}`}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="Resize agents panel"
          aria-valuemin={LEFT_MIN}
          aria-valuemax={maxLeftForViewport}
          aria-valuenow={leftOpen ? effLeft : 0}
          onPointerDown={startResize('left')}
          onKeyDown={onSplitterKeyDown('left')}
          onDoubleClick={() => setLeftOpen((o) => !o)}
        >
          <button
            type="button"
            className={`hl-edge-toggle${leftOpen ? '' : ' is-closed'}`}
            aria-label={leftOpen ? 'Close agents panel' : 'Open agents panel'}
            title={leftOpen ? 'Close agents panel' : 'Open agents panel'}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setLeftOpen((o) => !o)}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {leftOpen ? <polyline points="15 18 9 12 15 6" /> : <polyline points="9 18 15 12 9 6" />}
            </svg>
          </button>
        </div>
      </div>

      <main className="hl-chat" aria-label="Active agent workspace">
        <TopBar
          tabs={tabs}
          activeTabId={activeTab.id}
          onSelectTab={setActiveTabId}
          onCloseTab={closeTab}
          onOpenCommandT={() => setCmdTOpen(true)}
        />
        <div className="hl-chat-scroll">
          <div className="hl-pane-wrap" hidden={activeTab.kind !== 'agent'}>
            {vm.state.activeView === 'needs-you' && <NeedsYouView />}
            {vm.state.activeView === 'crews' && <CrewsView />}
            {vm.state.activeView === 'trail' && <TrailView />}
          </div>
          {tabs
            .filter((t) => t.kind !== 'agent')
            .map((t) => (
              <div key={t.id} className="hl-pane-wrap" hidden={activeTab.id !== t.id}>
                {t.kind === 'terminal' && <TerminalPane />}
                {t.kind === 'diff' && <DiffPane />}
                {t.kind === 'browser' && <BrowserPane />}
              </div>
            ))}
        </div>
        <div className="hl-chat-composer" hidden={activeTab.kind !== 'agent'}>
          <VoiceComposer onOpenOrgModal={() => setOpenModal('org')} />
        </div>
      </main>

      <div className={`hl-pane-slot right${showRight ? '' : ' is-collapsed'}`}>
        <div
          className={`hl-splitter right${draggingSide === 'right' ? ' is-active' : ''}`}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="Resize activity panel"
          aria-valuemin={RIGHT_MIN}
          aria-valuemax={maxRightForViewport}
          aria-valuenow={rightOpen ? effRight : 0}
          onPointerDown={startResize('right')}
          onKeyDown={onSplitterKeyDown('right')}
          onDoubleClick={() => setRightOpen((o) => !o)}
        >
          <button
            type="button"
            className={`hl-edge-toggle${rightOpen ? '' : ' is-closed'}`}
            aria-label={rightOpen ? 'Close activity panel' : 'Open activity panel'}
            title={rightOpen ? 'Close activity panel' : 'Open activity panel'}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setRightOpen((o) => !o)}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {rightOpen ? <polyline points="9 18 15 12 9 6" /> : <polyline points="15 18 9 12 15 6" />}
            </svg>
          </button>
        </div>

        {showRight && (
          <aside className="hl-inspector" aria-label="Activity">
            <div className="hl-inspector-head">
              <h2 className="hl-inspector-title">Activity</h2>
              <Liquid
                ref={filterWrapRef}
                className="hl-goo-tabs"
                blur={4}
                contrast={20}
                fill="#ffffff"
                shadow="inset 0 1px 0 rgba(255, 255, 255, 0.35)"
                role="group"
                aria-label="Filter activity panels"
              >
                {filterPill.width > 0 && (
                  <Liquid.Item
                    effect="move"
                    move={{ springiness: 0.58, wobble: 0.45, stretch: 0.35, trail: 0.55 }}
                  >
                    <span
                      className="hl-goo-pill"
                      style={{
                        transform: `translate(${filterPill.left}px, ${filterPill.top}px)`,
                        width: filterPill.width,
                        height: filterPill.height,
                      }}
                      aria-hidden="true"
                    />
                  </Liquid.Item>
                )}
                {INSPECTOR_FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    data-filter={f.id}
                    className={`hl-goo-tab${filter === f.id ? ' active' : ''}`}
                    aria-pressed={filter === f.id}
                    onClick={() => setFilter(f.id)}
                  >
                    {f.label}
                  </button>
                ))}
              </Liquid>
            </div>
            {filter !== 'context' && <CallsProgressRail />}
            {filter !== 'calls' && <UsageContextChart />}
            {filter !== 'calls' && <EffortSlider />}
          </aside>
        )}
      </div>

      {cmdTOpen && <CommandTPicker onPick={openOrFocusTab} onClose={() => setCmdTOpen(false)} />}
      {openModal === 'org' && <OrgSetupModal onClose={() => setOpenModal(null)} />}
      {openModal === 'slack' && <SlackAgentsModal onClose={() => setOpenModal(null)} />}
      {openModal === 'new-agent' && <NewAgentModal onClose={() => setOpenModal(null)} />}
    </div>
  );
}

function getSafeLocalStorage(): Storage | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function App() {
  const controllerRef = useRef<CockpitController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createCockpitController({ storage: getSafeLocalStorage() });
  }
  const controller = controllerRef.current;

  useEffect(() => {
    void controller.init();
  }, [controller]);

  return (
    <CockpitControllerContext.Provider value={controller}>
      <CockpitShell />
    </CockpitControllerContext.Provider>
  );
}

export default App;
