import { useEffect, useRef, useState } from 'react';
import {
  CockpitControllerContext,
  createCockpitController,
  useCockpit,
  type CockpitController,
} from './lib/cockpitController';
import {
  CrewsView,
  HalftoneBackdrop,
  NeedsYouView,
  SessionSidebar,
  TopBar,
  TrailView,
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

/** True when a key press belongs to a text field and must not trigger shell shortcuts. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

function CockpitShell() {
  const { vm } = useCockpit();
  const [openModal, setOpenModal] = useState<ActiveModal>(null);
  const [filter, setFilter] = useState<InspectorFilter>('all');

  // Hoplite's `C` shortcut: open New agent from anywhere outside a text field or open dialog/menu.
  useEffect(() => {
    if (openModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'c' || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      e.preventDefault();
      setOpenModal('new-agent');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openModal]);

  return (
    <div className="hl-tray">
      <SessionSidebar
        onOpenNewAgent={() => setOpenModal('new-agent')}
        onOpenOrgModal={() => setOpenModal('org')}
        onOpenSlackModal={() => setOpenModal('slack')}
      />

      <main className="hl-chat" aria-label="Active agent chat">
        <HalftoneBackdrop />
        <TopBar onOpenSlackModal={() => setOpenModal('slack')} />
        <div className="hl-chat-scroll">
          {vm.state.activeView === 'needs-you' && <NeedsYouView />}
          {vm.state.activeView === 'crews' && <CrewsView />}
          {vm.state.activeView === 'trail' && <TrailView />}
        </div>
        <div className="hl-chat-composer">
          <VoiceComposer />
        </div>
      </main>

      <aside className="hl-inspector" aria-label="Activity and telemetry">
        <div className="hl-inspector-head">
          <span className="hl-inspector-title">
            Activity
            <span className="hl-gate-pill" title="Local PingOne Gate simulation; no live PingOne CIBA backend connected">
              <span className="hl-gate-dot" aria-hidden="true" />
              Gate Sim Active
            </span>
          </span>
          <div className="hl-tabs" role="group" aria-label="Filter activity panels">
            {INSPECTOR_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={`hl-tab${filter === f.id ? ' active' : ''}`}
                aria-pressed={filter === f.id}
                onClick={() => setFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
        {filter !== 'context' && <CallsProgressRail />}
        {filter !== 'calls' && <UsageContextChart />}
        {filter !== 'calls' && <EffortSlider />}
      </aside>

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
