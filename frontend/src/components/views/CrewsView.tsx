import { useCockpit } from '../../lib/cockpitController';
import { getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { CLAUDE_MODELS, CREW_TEMPLATES, THINKING_EFFORTS } from '../../lib/orgConfig';
import { CopyButton } from '../modals/OrgSetupModal';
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
      {vm.telemetry.lastNotice && (
        <div className="tool-row" role="status">
          <div className="tool-row-left">
            <span className="tool-row-text">{vm.telemetry.lastNotice}</span>
          </div>
        </div>
      )}

      <section className="view-section" aria-label="Active sessions">
        <h2 className="section-title">Active sessions</h2>
        <div className="crew-grid">
          {sessions.map((s) => {
            const bg = getHalftoneByIndex(s.backgroundIndex);
            return (
              <article key={s.id} className={`crew-tile${s.id === activeSessionId ? ' selected' : ''}`}>
                <img className="scene-thumbnail" src={bg.src} alt={bg.description} />
                <div className="crew-tile-body">
                  <div className="crew-tile-head">
                    <div>
                      <h3 className="card-title">{bg.title}</h3>
                      <div className="card-meta mono">{s.environment} · {s.role}</div>
                    </div>
                    <span className="card-chip">{s.status}</span>
                  </div>
                  <div className="handle-row">
                    <span className="inline-chip mono">{s.slackHandle}</span>
                    <CopyButton text={s.slackHandle} label="Copy" />
                  </div>
                  <div className="pill-list">
                    <span className="tool-pill">{labelOf(CLAUDE_MODELS, s.model)}</span>
                    <span className="tool-pill">{labelOf(THINKING_EFFORTS, s.thinkingEffort)}</span>
                  </div>
                  <button
                    className="compact-btn"
                    type="button"
                    onClick={() => {
                      controller.selectSession(s.id);
                      controller.setActiveView('needs-you');
                    }}
                  >
                    Focus
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section className="view-section" aria-label="Crew templates">
        <h2 className="section-title">Templates</h2>
        <div className="template-grid">
          {CREW_TEMPLATES.filter((t) => t.id !== 'custom').map((t) => (
            <article key={t.id} className="template-tile">
              <div>
                <h3 className="card-title">{t.name}</h3>
                <div className="card-meta">{t.team}</div>
              </div>
              <div className="template-foot">
                <span className="tool-pill">{labelOf(CLAUDE_MODELS, t.defaultModel)}</span>
                <button className="compact-btn" type="button" onClick={() => deploy(t.id)}>
                  Deploy
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
