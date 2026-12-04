import { useCockpit } from '../../lib/cockpitController';
import type { AnthropicRouteKind, CockpitView } from '../../types/cockpit';
import '../../styles/extensions.css';

export const ROUTE_LABELS: Readonly<Record<AnthropicRouteKind, string>> = {
  'anthropic-org': 'API',
  bedrock: 'Bedrock',
  vertex: 'Vertex',
};

const TABS: readonly { readonly id: CockpitView; readonly label: string }[] = [
  { id: 'needs-you', label: 'Needs you' },
  { id: 'crews', label: 'Crews' },
  { id: 'trail', label: 'Trail' },
];

/** Juice's slack icon, verbatim. */
export function SlackIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14.5 10c-.83 0-1.5-.67-1.5-1.5v-5c0-.83.67-1.5 1.5-1.5s1.5.67 1.5 1.5v5c0 .83-.67 1.5-1.5 1.5z" />
      <path d="M20.5 10H19V8.5c0-.83.67-1.5 1.5-1.5s1.5.67 1.5 1.5-.67 1.5-1.5 1.5z" />
      <path d="M9.5 14c.83 0 1.5.67 1.5 1.5v5c0 .83-.67 1.5-1.5 1.5S8 21.33 8 20.5v-5c0-.83.67-1.5 1.5-1.5z" />
      <path d="M3.5 14H5v1.5c0 .83-.67 1.5-1.5 1.5S2 16.33 2 15.5 2.67 14 3.5 14z" />
      <path d="M14 14.5c0-.83.67-1.5 1.5-1.5h5c.83 0 1.5.67 1.5 1.5s-.67 1.5-1.5 1.5h-5c-.83 0-1.5-.67-1.5-1.5z" />
      <path d="M15.5 19H14v1.5c0 .83.67 1.5 1.5 1.5s1.5-.67 1.5-1.5-.67-1.5-1.5-1.5z" />
      <path d="M10 9.5C10 10.33 9.33 11 8.5 11h-5C2.67 11 2 10.33 2 9.5S2.67 8 3.5 8h5c.83 0 1.5.67 1.5 1.5z" />
      <path d="M8.5 5H10V3.5C10 2.67 9.33 2 8.5 2S7 2.67 7 3.5 7.67 5 8.5 5z" />
    </svg>
  );
}

export interface TopBarProps {
  readonly onOpenOrgModal: () => void;
  readonly onOpenSlackModal: () => void;
}

export function TopBar({ onOpenOrgModal, onOpenSlackModal }: TopBarProps) {
  const { controller, vm } = useCockpit();
  const org = vm.state.orgConfig;
  const active = vm.state.activeView;

  return (
    <header className="topbar">
      <div className="topbar-left">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="11" fill="#ffffff" />
          <path d="M9 17V7h4.5a3 3 0 0 1 0 6H9" stroke="#030406" strokeWidth="2.2" strokeLinecap="square" strokeLinejoin="miter" />
        </svg>
        <span className="wordmark">pong</span>
      </div>

      <nav className="topbar-tabs" aria-label="Primary navigation">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            className={`nav-tab${active === tab.id ? ' active' : ''}`}
            type="button"
            aria-current={active === tab.id ? 'page' : undefined}
            onClick={() => controller.setActiveView(tab.id)}
          >
            {tab.label}
            {tab.id === 'needs-you' && (
              <span className="tab-badge" style={vm.pendingCount === 0 ? { opacity: 0.45 } : undefined}>
                {vm.pendingCount}
              </span>
            )}
          </button>
        ))}
      </nav>

      <div className="topbar-right">
        <button
          className="org-pill"
          type="button"
          title="Connected Anthropic Organization & PingOne Gate"
          onClick={onOpenOrgModal}
        >
          <span className="gate-dot" aria-hidden="true" />
          <span>Anthropic Org · {org.orgName || 'Not connected'}</span>
          <span className="route-meta">{ROUTE_LABELS[org.route]} · Gate Active</span>
        </button>

        <button className="slack-btn" type="button" onClick={onOpenSlackModal}>
          <SlackIcon />
          Slack @ Agents
        </button>
      </div>
    </header>
  );
}
