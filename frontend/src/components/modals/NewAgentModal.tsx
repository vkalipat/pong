import { useState, type FormEvent } from 'react';
import { useCockpit } from '../../lib/cockpitController';
import { allocateNextHalftoneIndex, getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { CLAUDE_MODELS, CREW_TEMPLATES } from '../../lib/orgConfig';
import { generateUniqueSlackHandle } from '../../lib/slackIntegration';
import type { ClaudeModelId, CrewTemplateId } from '../../types/cockpit';
import { sceneLabel } from '../views/HalftoneBackdrop';
import { ModalFrame } from './OrgSetupModal';
import '../../styles/extensions.css';

// Same fallback as CockpitController.createAgent.
const FALLBACK_NAME = 'Ping Agent';
// generateUniqueSlackHandle keeps 27 slug characters; a longer name could preview a different handle than the store assigns.
const MAX_NAME = 27;

export function NewAgentModal({ onClose }: { onClose: () => void }) {
  const { controller, vm } = useCockpit();
  const { orgConfig, slackWorkspace, sessions, slackBindings, backgroundAssignments } = vm.state;

  const [name, setName] = useState('');
  const [templateId, setTemplateId] = useState<CrewTemplateId>('demo-tenant-builder');
  const [role, setRole] = useState<'captain' | 'worker'>('captain');
  const [model, setModel] = useState<ClaudeModelId>(
    CREW_TEMPLATES.find((t) => t.id === 'demo-tenant-builder')?.defaultModel ?? orgConfig.defaultModel,
  );
  const [environment, setEnvironment] = useState(orgConfig.pingOneSandboxEnv);
  const [channels, setChannels] = useState((slackWorkspace.defaultChannels.length ? slackWorkspace.defaultChannels : ['#pong-demo']).join(', '));

  const template = CREW_TEMPLATES.find((t) => t.id === templateId);
  // An empty name takes the template's name; the preview and the created agent use the same value.
  const effectiveName = name.trim() || template?.name || FALLBACK_NAME;
  const nextScene = getHalftoneByIndex(allocateNextHalftoneIndex(Object.values(backgroundAssignments)));
  const nextHandle = generateUniqueSlackHandle(effectiveName, [
    ...sessions.map((s) => s.slackHandle),
    ...slackBindings.map((b) => b.handle),
  ]);

  const pickTemplate = (id: CrewTemplateId) => {
    setTemplateId(id);
    const t = CREW_TEMPLATES.find((x) => x.id === id);
    if (t) setModel(t.defaultModel);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const created = controller.createAgent({
      name: effectiveName,
      crewTemplate: templateId,
      role,
      model,
      environment: environment.trim() || undefined,
      slackChannels: channels
        .split(/[\s,]+/)
        .filter(Boolean)
        .map((c) => (c.startsWith('#') ? c : `#${c}`)),
    });
    if (template) controller.updateSessionThinking(created.id, template.defaultThinking);
    onClose();
  };

  return (
    <ModalFrame title="New Agent" subtitle="Every agent gets its own halftone scene and Slack handle" onClose={onClose}>
      <form className="modal-form" onSubmit={submit}>
        <div className="field-grid">
          <label className="field">
            <span className="field-label">Agent name</span>
            <input
              className="field-input"
              value={name}
              maxLength={MAX_NAME}
              placeholder={template?.name ?? FALLBACK_NAME}
              autoFocus
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Ping team template</span>
            <select className="field-input" value={templateId} onChange={(e) => pickTemplate(e.target.value as CrewTemplateId)}>
              {CREW_TEMPLATES.map((t) => (
                <option key={t.id} value={t.id}>{t.name} · {t.team}</option>
              ))}
            </select>
          </label>
          <div className="field">
            <span className="field-label">Role</span>
            <div className="segmented" role="radiogroup" aria-label="Role">
              {(['captain', 'worker'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  aria-checked={role === r}
                  className={`nav-tab${role === r ? ' active' : ''}`}
                  onClick={() => setRole(r)}
                >
                  {r === 'captain' ? 'Captain' : 'Worker'}
                </button>
              ))}
            </div>
          </div>
          <label className="field">
            <span className="field-label">Claude model</span>
            <select className="field-input" value={model} onChange={(e) => setModel(e.target.value as ClaudeModelId)}>
              {CLAUDE_MODELS.map((m) => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Target PingOne environment</span>
            <input
              className="field-input mono"
              list="pong-env-options"
              value={environment}
              onChange={(e) => setEnvironment(e.target.value)}
            />
            <datalist id="pong-env-options">
              <option value={orgConfig.pingOneSandboxEnv} />
              <option value={orgConfig.pingOneHomeEnv} />
            </datalist>
          </label>
          <label className="field">
            <span className="field-label">Slack channels</span>
            <input className="field-input mono" value={channels} onChange={(e) => setChannels(e.target.value)} />
          </label>
        </div>

        {template && <div className="card-meta">Starts when: {template.startsWhen}. You approve: {template.humanApproves}.</div>}

        <div className="preview-strip">
          <img className="scene-thumbnail" src={nextScene.src} alt={nextScene.description} />
          <div className="preview-facts">
            <div>
              <div className="field-label">Halftone scene</div>
              <div className="mono strong">{sceneLabel(nextScene)}</div>
            </div>
            <div>
              <div className="field-label">Slack handle</div>
              <div className="mono strong">{nextHandle}</div>
            </div>
          </div>
        </div>

        <div className="modal-actions">
          <button className="compact-btn" type="button" onClick={onClose}>Cancel</button>
          <button className="btn-primary" type="submit">Create Agent</button>
        </div>
      </form>
    </ModalFrame>
  );
}
