import { useCockpit } from '../../lib/cockpitController';
import { getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { AGENT_HARNESS_MODES, CLAUDE_MODELS, CREW_TEMPLATES, THINKING_EFFORTS } from '../../lib/orgConfig';
import { CopyButton } from '../modals/OrgSetupModal';
import { sceneLabel } from './HalftoneBackdrop';
import '../../styles/extensions.css';

const labelOf = <T extends string>(list: readonly { readonly id: T; readonly label: string }[], id: T) =>
  list.find((x) => x.id === id)?.label ?? id;

export function CrewsView() {
  const { controller, vm } = useCockpit();
  const { sessions, activeSessionId } = vm.state;

  const deploy = (templateId: (typeof CREW_TEMPLATES)[number]['id']) => {
    const template = CREW_TEMPLATES.find((t) => t.id === templateId);
    if (!template) return;
    const created = controller.createAgent({
      name: template.name,
      crewTemplate: template.id,
      role: 'captain',
      model: template.defaultModel,
    });
    controller.updateSessionThinking(created.id, template.defaultThinking);
  };

  return (
    <div className="conversation">
      <div className="session-intro">
        <div className="caption-line">
          <span className="caption-lead">Crews</span>
          <span>·</span>
          <span className="inline-chip">{sessions.length} sessions</span>
          <span className="inline-chip" title="Local PingOne Gate simulation; no live CIBA backend connected">
            PingOne Gate · Local Sim
          </span>
        </div>
        {vm.telemetry.lastNotice && (
          <div className="tool-row">
            <div className="tool-row-left">
              <span className="tool-row-text">{vm.telemetry.lastNotice}</span>
            </div>
          </div>
        )}
      </div>

      <section className="view-section" aria-label="Active crews and sessions">
        <div className="section-title">Active crews &amp; sessions</div>
        <div className="crew-grid">
          {sessions.map((s) => {
            const bg = getHalftoneByIndex(s.backgroundIndex);
            return (
              <article key={s.id} className={`crew-tile${s.id === activeSessionId ? ' selected' : ''}`}>
                <img className="scene-thumbnail" src={bg.src} alt={bg.description} />
                <div className="crew-tile-body">
                  <div className="crew-tile-head">
                    <div>
                      <div className="card-title">{s.name}</div>
                      <div className="card-meta">{s.crewName} · {s.role} · {s.environment}</div>
                    </div>
                    <span className="card-chip">{s.status}</span>
                  </div>
                  <div className="card-meta mono">{sceneLabel(bg)}</div>
                  <div className="handle-row">
                    <span className="inline-chip mono">{s.slackHandle}</span>
                    <CopyButton text={s.slackHandle} label="Copy" />
                  </div>
                  <div className="pill-list">
                    <span className="tool-pill">{labelOf(CLAUDE_MODELS, s.model)}</span>
                    <span className="tool-pill">Thinking {labelOf(THINKING_EFFORTS, s.thinkingEffort)}</span>
                    <span className="tool-pill">{labelOf(AGENT_HARNESS_MODES, s.harnessMode)}</span>
                  </div>
                  {s.allowedTools.length > 0 && (
                    <div className="pill-list">
                      {s.allowedTools.map((t) => (
                        <span key={t} className="tool-pill mono">{t}</span>
                      ))}
                    </div>
                  )}
                  <button
                    className="compact-btn"
                    type="button"
                    onClick={() => {
                      controller.selectSession(s.id);
                      controller.setActiveView('needs-you');
                    }}
                  >
                    Focus Session
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section className="view-section" aria-label="Ping Identity crew templates">
        <div className="section-title">Ping Identity crew templates</div>
        <div className="template-grid">
          {CREW_TEMPLATES.filter((t) => t.id !== 'custom').map((t) => (
            <article key={t.id} className="template-tile">
              <div>
                <div className="card-title">{t.name}</div>
                <div className="card-meta">{t.team}</div>
              </div>
              <div className="template-line"><span>Starts when</span>{t.startsWhen}</div>
              <div className="template-line"><span>You approve</span>{t.humanApproves}</div>
              <div className="template-foot">
                <span className="tool-pill">{labelOf(CLAUDE_MODELS, t.defaultModel)}</span>
                <button className="compact-btn" type="button" onClick={() => deploy(t.id)}>
                  Deploy Crew
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
