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
  HalftoneSceneChip,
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

function CockpitShell() {
  const { vm } = useCockpit();
  const [openModal, setOpenModal] = useState<ActiveModal>(null);

  return (
    <>
      <HalftoneBackdrop />
      <div className="app-shell">
        <TopBar
          onOpenOrgModal={() => setOpenModal('org')}
          onOpenSlackModal={() => setOpenModal('slack')}
        />

        <main className="workspace">
          <SessionSidebar onOpenNewAgent={() => setOpenModal('new-agent')} />

          <section className="center-col glass-col" aria-label="Active session workspace">
            {vm.state.activeView === 'needs-you' && <NeedsYouView />}
            {vm.state.activeView === 'crews' && <CrewsView />}
            {vm.state.activeView === 'trail' && <TrailView />}
            <VoiceComposer />
          </section>

          <aside className="right-rail glass-col" aria-label="Live telemetry panels">
            <CallsProgressRail />
            <UsageContextChart />
            <EffortSlider />
          </aside>
        </main>

        <footer className="footer">
          <span>
            {vm.telemetry.lastNotice ?? 'Local-first · MCP tools · Gate-Enforced'}
          </span>
          <div className="footer-links">
            <HalftoneSceneChip />
            <a
              href="#org"
              onClick={(e) => {
                e.preventDefault();
                setOpenModal('org');
              }}
            >
              Org Setup
            </a>
            <a
              href="#slack"
              onClick={(e) => {
                e.preventDefault();
                setOpenModal('slack');
              }}
            >
              Slack @
            </a>
          </div>
        </footer>

        {openModal === 'org' && <OrgSetupModal onClose={() => setOpenModal(null)} />}
        {openModal === 'slack' && <SlackAgentsModal onClose={() => setOpenModal(null)} />}
        {openModal === 'new-agent' && <NewAgentModal onClose={() => setOpenModal(null)} />}
      </div>
    </>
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
