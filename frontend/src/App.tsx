// Pong — Personal multi-agent desktop workspace shell.
import './styles/hoplite-shell.css';
import './styles/extensions.css';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { Liquid } from 'liquid-gooey';
import { PongContext, PongController, usePong } from './lib/pongController';
import { DeviceSyncModal, LaunchAgentModal, OnboardingModal, SettingsModal, type SettingsTabId } from './components/modals';
import {
  AgentChatView,
  AgentRail,
  AgentStatusTicker,
  CommandTModal,
  DEFAULT_AGENT_TAB,
  GitDiffPane,
  InteractiveTerminalPane,
  LandmarkBackdrop,
  LocalPreviewPane,
  OverviewBoard,
  WorkspaceHeader,
  type WorkspaceTab,
  type WorkspaceTabKind,
} from './components/views';
import { CommandComposer, SessionContextPanel, ToolActivityPanel } from './components/widgets';

type ModalState =
  | { readonly kind: 'settings'; readonly tab: SettingsTabId }
  | { readonly kind: 'launch'; readonly presetProjectPath?: string; readonly initialTab?: 'new' | 'resume' }
  | { readonly kind: 'device-sync' }
  | null;
type InspectorTab = 'all' | 'activity' | 'context';
type SurfaceMode = 'chat' | 'overview';

const INSPECTOR_TABS: readonly { readonly id: InspectorTab; readonly label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'activity', label: 'Activity' },
  { id: 'context', label: 'Context' },
];

const LEFT_DEFAULT = 264;
const LEFT_MIN = 220;
const LEFT_MAX = 380;
const RIGHT_DEFAULT = 416;
const RIGHT_MIN = 310;
const RIGHT_MAX = 560;
const CENTER_MIN = 360;

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

const isEditable = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');

const Chevron = ({ dir }: { dir: 'left' | 'right' }) => (
  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points={dir === 'left' ? '15 18 9 12 15 6' : '9 18 15 12 9 6'} />
  </svg>
);

function PongShell() {
  const { controller, vm } = usePong();
  const [surfaceMode, setSurfaceMode] = useState<SurfaceMode>('chat');
  const [modal, setModal] = useState<ModalState>(null);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const onboardingCheckedRef = useRef(false);
  const [cmdTOpen, setCmdTOpen] = useState(false);
  const [tabs, setTabs] = useState<WorkspaceTab[]>([DEFAULT_AGENT_TAB]);
  const [activeTabId, setActiveTabId] = useState<string>(DEFAULT_AGENT_TAB.id);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('all');

  const [leftWidth, setLeftWidth] = useState(LEFT_DEFAULT);
  const [rightWidth, setRightWidth] = useState(RIGHT_DEFAULT);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [resizingSide, setResizingSide] = useState<'left' | 'right' | null>(null);
  const dragRef = useRef<{ side: 'left' | 'right'; startX: number; startW: number } | null>(null);

  const inspTabWrapRef = useRef<HTMLDivElement>(null);
  const [inspPill, setInspPill] = useState<{ left: number; top: number; width: number; height: number }>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });

  // Open personalized onboarding once after daemon bootstrap if not yet completed
  useEffect(() => {
    if (!vm.hydrated || onboardingCheckedRef.current) return;
    onboardingCheckedRef.current = true;
    if (!vm.daemonError && !vm.state.profile.onboardingCompleted) {
      setOnboardingOpen(true);
    }
  }, [vm.hydrated, vm.daemonError, vm.state.profile.onboardingCompleted]);

  useEffect(() => {
    const wrap = inspTabWrapRef.current;
    const measure = () => {
      const el = wrap?.querySelector<HTMLElement>(`[data-insp="${inspectorTab}"]`);
      if (!wrap || !el) return;
      setInspPill({ left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight });
    };
    measure();
    const ro = wrap ? new ResizeObserver(measure) : null;
    if (wrap) ro?.observe(wrap);
    return () => ro?.disconnect();
  }, [inspectorTab, rightOpen, rightWidth]);

  useEffect(() => {
    const { skyHex, horizonHex, accentHex } = vm.activeBackground;
    const root = document.documentElement.style;
    root.setProperty('--pong-sky', skyHex);
    root.setProperty('--pong-horizon', horizonHex);
    root.setProperty('--pong-accent', accentHex);
  }, [vm.activeBackground]);

  const openPaneTab = useCallback(
    (kind: Exclude<WorkspaceTabKind, 'agent'>, title: string) => {
      setSurfaceMode('chat');
      const targetCwd = vm.activeSession?.cwd;
      setTabs((prev) => {
        // For terminal tabs, reuse an existing terminal for the same cwd so switching agents never kills running shells
        const existing =
          kind === 'terminal'
            ? prev.find((t) => t.kind === 'terminal' && t.cwd === targetCwd)
            : prev.find((t) => t.kind === kind);
        if (existing) {
          setActiveTabId(existing.id);
          return prev;
        }
        const id = `tab-${kind}-${Date.now().toString(36)}`;
        setActiveTabId(id);
        return [...prev, { id, kind, title, ...(kind === 'terminal' ? { cwd: targetCwd } : {}) }];
      });
      setCmdTOpen(false);
    },
    [vm.activeSession?.cwd],
  );

  const closePaneTab = useCallback((id: string) => {
    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== id);
      setActiveTabId((cur) => (cur === id ? (next[next.length - 1]?.id ?? DEFAULT_AGENT_TAB.id) : cur));
      return next.length > 0 ? next : [DEFAULT_AGENT_TAB];
    });
  }, []);

  const openAgentChat = useCallback(
    (sessionId: string) => {
      controller.selectSession(sessionId);
      setSurfaceMode('chat');
      setActiveTabId(DEFAULT_AGENT_TAB.id);
    },
    [controller],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 't') {
        if (modal || onboardingOpen) return;
        e.preventDefault();
        if (vm.activeSession) setCmdTOpen((open) => !open);
        return;
      }
      if (modal || cmdTOpen || onboardingOpen || isEditable(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'c' || e.key === 'C') {
        e.preventDefault();
        setModal({ kind: 'launch', initialTab: 'new' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal, cmdTOpen, onboardingOpen, vm.activeSession]);

  const beginResize = (side: 'left' | 'right') => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    if ((side === 'left' && !leftOpen) || (side === 'right' && !rightOpen)) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { side, startX: e.clientX, startW: side === 'left' ? leftWidth : rightWidth };
    setResizingSide(side);
  };

  const moveResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const vw = window.innerWidth;
    if (drag.side === 'left') {
      const max = Math.min(LEFT_MAX, vw - (rightOpen ? rightWidth : 0) - CENTER_MIN);
      setLeftWidth(clamp(drag.startW + (e.clientX - drag.startX), LEFT_MIN, Math.max(LEFT_MIN, max)));
    } else {
      const max = Math.min(RIGHT_MAX, vw - (leftOpen ? leftWidth : 0) - CENTER_MIN);
      setRightWidth(clamp(drag.startW - (e.clientX - drag.startX), RIGHT_MIN, Math.max(RIGHT_MIN, max)));
    }
  };

  const endResize = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setResizingSide(null);
  };

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? DEFAULT_AGENT_TAB;
  const showRight = surfaceMode === 'chat' && rightOpen;
  const gridCols = `${leftOpen ? leftWidth : 0}px minmax(0, 1fr) ${showRight ? rightWidth : 0}px`;
  const trayStyle = { gridTemplateColumns: gridCols } as CSSProperties;

  return (
    <>
      <LandmarkBackdrop />
      <div className={resizingSide ? 'hl-tray is-resizing' : 'hl-tray'} style={trayStyle}>
        <div className={leftOpen ? 'hl-pane-slot left' : 'hl-pane-slot left is-collapsed'}>
          {leftOpen && (
            <AgentRail
              surfaceMode={surfaceMode}
              onSelectOverview={() => setSurfaceMode('overview')}
              onSelectAgent={openAgentChat}
              onOpenLaunchAgent={(presetProjectPath, initialTab) =>
                setModal({ kind: 'launch', presetProjectPath, initialTab })
              }
              onOpenSettings={(tab = 'general') => setModal({ kind: 'settings', tab })}
            />
          )}
          <div
            className={resizingSide === 'left' ? 'hl-splitter left is-active' : 'hl-splitter left'}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize workspaces sidebar"
            onPointerDown={beginResize('left')}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onDoubleClick={() => setLeftWidth(LEFT_DEFAULT)}
          >
            <button
              type="button"
              className={leftOpen ? 'hl-edge-toggle' : 'hl-edge-toggle is-closed'}
              aria-label={leftOpen ? 'Hide workspaces sidebar' : 'Show workspaces sidebar'}
              aria-expanded={leftOpen}
              onClick={() => setLeftOpen((o) => !o)}
            >
              <Chevron dir={leftOpen ? 'left' : 'right'} />
            </button>
          </div>
        </div>

        <main className="hl-chat">
          {surfaceMode === 'overview' && (
            <OverviewBoard
              onOpenAgentChat={openAgentChat}
              onOpenLaunchAgent={(presetProjectPath, initialTab) =>
                setModal({ kind: 'launch', presetProjectPath, initialTab })
              }
              onOpenDeviceSync={() => setModal({ kind: 'device-sync' })}
            />
          )}

          <div className="hl-workspace-shell" hidden={surfaceMode !== 'chat'}>
            <WorkspaceHeader
              tabs={tabs}
              activeTabId={activeTab.id}
              onSelectTab={setActiveTabId}
              onCloseTab={closePaneTab}
              onOpenCommandT={() => setCmdTOpen(true)}
            />
            <div className="hl-chat-scroll">
              <div className="hl-pane-wrap" hidden={activeTab.kind !== 'agent'}>
                <AgentChatView
                  isVisible={surfaceMode === 'chat' && activeTab.kind === 'agent'}
                  onOpenLaunchAgent={(presetProjectPath, initialTab) =>
                    setModal({ kind: 'launch', presetProjectPath, initialTab })
                  }
                  onOpenOnboarding={() => setOnboardingOpen(true)}
                />
              </div>
              {tabs
                .filter((t) => t.kind !== 'agent')
                .map((t) => (
                  <div key={t.id} className="hl-pane-wrap" hidden={activeTab.id !== t.id}>
                    {t.kind === 'terminal' && <InteractiveTerminalPane initialCwd={t.cwd} />}
                    {t.kind === 'diff' && <GitDiffPane />}
                    {t.kind === 'browser' && <LocalPreviewPane />}
                  </div>
                ))}
            </div>
            <div className="hl-chat-composer" hidden={activeTab.kind !== 'agent'}>
              <AgentStatusTicker />
              <CommandComposer
                onOpenSettings={(tab = 'mcp') => setModal({ kind: 'settings', tab })}
                modalOpen={modal !== null || cmdTOpen || onboardingOpen}
                hidden={surfaceMode !== 'chat' || activeTab.kind !== 'agent'}
              />
            </div>
          </div>
        </main>

        {surfaceMode === 'chat' && (
          <div className={rightOpen ? 'hl-pane-slot right' : 'hl-pane-slot right is-collapsed'}>
            <div
              className={resizingSide === 'right' ? 'hl-splitter right is-active' : 'hl-splitter right'}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize runtime sidebar"
              onPointerDown={beginResize('right')}
              onPointerMove={moveResize}
              onPointerUp={endResize}
              onPointerCancel={endResize}
              onDoubleClick={() => setRightWidth(RIGHT_DEFAULT)}
            >
              <button
                type="button"
                className={rightOpen ? 'hl-edge-toggle' : 'hl-edge-toggle is-closed'}
                aria-label={rightOpen ? 'Hide runtime sidebar' : 'Show runtime sidebar'}
                aria-expanded={rightOpen}
                onClick={() => setRightOpen((o) => !o)}
              >
                <Chevron dir={rightOpen ? 'right' : 'left'} />
              </button>
            </div>
            {rightOpen && (
              <aside className="hl-inspector" aria-label="Agent runtime">
                <header className="hl-inspector-head">
                  <span className="hl-inspector-title">Runtime</span>
                  <Liquid
                    ref={inspTabWrapRef}
                    className="hl-goo-tabs"
                    blur={4}
                    contrast={20}
                    fill="#ffffff"
                    shadow="inset 0 1px 0 rgba(255, 255, 255, 0.35)"
                    role="tablist"
                    aria-label="Runtime panels"
                  >
                    {inspPill.width > 0 && (
                      <Liquid.Item
                        effect="move"
                        move={{ springiness: 0.56, wobble: 0.45, stretch: 0.36, trail: 0.56 }}
                      >
                        <span
                          className="hl-goo-pill"
                          style={{
                            transform: `translate(${inspPill.left}px, ${inspPill.top}px)`,
                            width: inspPill.width,
                            height: inspPill.height,
                          }}
                          aria-hidden="true"
                        />
                      </Liquid.Item>
                    )}
                    {INSPECTOR_TABS.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        role="tab"
                        data-insp={t.id}
                        className={`hl-goo-tab${inspectorTab === t.id ? ' active' : ''}`}
                        aria-selected={inspectorTab === t.id}
                        onClick={() => setInspectorTab(t.id)}
                      >
                        {t.label}
                      </button>
                    ))}
                  </Liquid>
                </header>
                <div className="hl-inspector-body">
                  {(inspectorTab === 'all' || inspectorTab === 'activity') && <ToolActivityPanel />}
                  {(inspectorTab === 'all' || inspectorTab === 'context') && <SessionContextPanel />}
                </div>
              </aside>
            )}
          </div>
        )}
      </div>

      {cmdTOpen && <CommandTModal onSelect={openPaneTab} onClose={() => setCmdTOpen(false)} />}
      {modal?.kind === 'settings' && (
        <SettingsModal
          initialTab={modal.tab}
          onClose={() => setModal(null)}
          onOpenOnboarding={() => setOnboardingOpen(true)}
        />
      )}
      {modal?.kind === 'launch' && (
        <LaunchAgentModal
          presetProjectPath={modal.presetProjectPath}
          initialTab={modal.initialTab}
          onClose={() => setModal(null)}
          onCreated={openAgentChat}
        />
      )}
      {modal?.kind === 'device-sync' && (
        <DeviceSyncModal onClose={() => setModal(null)} />
      )}
      {onboardingOpen && (
        <OnboardingModal
          onClose={() => setOnboardingOpen(false)}
          onLaunched={openAgentChat}
        />
      )}
    </>
  );
}

export default function App() {
  const controller = useMemo(() => new PongController(), []);
  useEffect(() => {
    void controller.init();
    return () => controller.dispose();
  }, [controller]);

  return (
    <PongContext.Provider value={controller}>
      <PongShell />
    </PongContext.Provider>
  );
}
