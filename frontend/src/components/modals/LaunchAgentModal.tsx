// Launch a new Pong agent with a unique landmark dither scene, avatar, model, and focused tools.
import { useState, type FormEvent } from 'react';
import { BotAvatar } from 'bot-avatars';
import { useCockpit } from '../../lib/cockpitController';
import { allocateNextHalftoneIndex, getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { avatarTypeForSession } from '../../lib/agentAvatars';
import { CLAUDE_MODELS } from '../../lib/orgConfig';
import { BUILTIN_TOOLS, getCustomMcpServers } from '../../lib/toolRegistry';
import type { ClaudeModelId } from '../../types/cockpit';
import { ModalFrame } from './SettingsModal';
import { PixelSelect } from '../widgets/PixelGridPopover';
import '../../styles/extensions.css';

const MAX_NAME = 40;

export interface LaunchAgentModalProps {
  readonly onClose: () => void;
  readonly onCreated?: (sessionId: string) => void;
}

export function LaunchAgentModal({ onClose, onCreated }: LaunchAgentModalProps) {
  const { controller, vm } = useCockpit();
  const { orgConfig, slackWorkspace, backgroundAssignments } = vm.state;

  const nextScene = getHalftoneByIndex(allocateNextHalftoneIndex(Object.values(backgroundAssignments)));
  const customConnectors = getCustomMcpServers(orgConfig);
  const [name, setName] = useState('');
  const [model, setModel] = useState<ClaudeModelId>(orgConfig.defaultModel);
  const [environment, setEnvironment] = useState(orgConfig.pingOneSandboxEnv);
  const [selectedTools, setSelectedTools] = useState<string[]>(['pingone', 'terminal']);
  const [selectedMcps, setSelectedMcps] = useState<string[]>(() =>
    customConnectors.filter((c) => c.enabled).map((c) => c.id),
  );

  const toggleTool = (id: string) => {
    setSelectedTools((prev) => (prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]));
  };

  const toggleMcp = (id: string) => {
    setSelectedMcps((prev) => (prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id]));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const custom = name.trim();
    const enabledMcps = [
      ...(selectedTools.includes('pingone') ? ['mcp-pong-gate'] : []),
      ...selectedMcps,
    ];
    const created = controller.createAgent({
      name: custom || nextScene.title,
      displayTitle: custom || nextScene.title,
      crewTemplate: 'custom',
      model,
      environment: environment.trim() || undefined,
      allowedTools: selectedTools,
      enabledMcpServers: enabledMcps,
      slackChannels: slackWorkspace.defaultChannels.length ? slackWorkspace.defaultChannels : ['#pong-demo'],
    });
    onCreated?.(created.id);
    onClose();
  };

  return (
    <ModalFrame title="New Agent" onClose={onClose}>
      <form className="modal-form" onSubmit={submit}>
        <div className="field-grid">
          <label className="field">
            <span className="field-label">Name</span>
            <input
              className="field-input"
              value={name}
              maxLength={MAX_NAME}
              placeholder={nextScene.title}
              autoFocus
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="field">
            <span className="field-label">Model</span>
            <PixelSelect
              label="Model"
              value={model}
              options={CLAUDE_MODELS.map((m) => ({ value: m.id, label: m.label }))}
              onChange={(next) => setModel(next)}
            />
          </div>
          <label className="field">
            <span className="field-label">Environment</span>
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
        </div>

        <div className="field">
          <span className="field-label">Tools</span>
          <div className="tool-toggle-grid">
            {BUILTIN_TOOLS.map((t) => {
              const on = selectedTools.includes(t.id);
              return (
                <button
                  key={t.id}
                  type="button"
                  className={`tool-toggle-btn${on ? ' on' : ''}`}
                  aria-pressed={on}
                  onClick={() => toggleTool(t.id)}
                >
                  <span>{t.label}</span>
                  <span className="tool-toggle-mark" aria-hidden="true">{on ? '✓' : '+'}</span>
                </button>
              );
            })}
            {customConnectors.map((m) => {
              const on = selectedMcps.includes(m.id);
              return (
                <button
                  key={m.id}
                  type="button"
                  className={`tool-toggle-btn${on ? ' on' : ''}`}
                  aria-pressed={on}
                  onClick={() => toggleMcp(m.id)}
                >
                  <span>{m.name}</span>
                  <span className="tool-toggle-mark" aria-hidden="true">{on ? '✓' : '+'}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="preview-strip">
          <img className="scene-thumbnail" src={nextScene.src} alt={nextScene.description} />
          <div className="preview-facts">
            <div className="preview-avatar-row">
              <BotAvatar
                type={avatarTypeForSession({ id: 'preview', backgroundIndex: nextScene.index })}
                state="default"
                color={nextScene.horizonHex}
                shading="plastic"
                size={36}
                theme="dark"
              />
              <div>
                <div className="field-label">Scene</div>
                <div className="strong">{nextScene.title}</div>
              </div>
            </div>
          </div>
        </div>

        <div className="modal-actions">
          <button className="compact-btn" type="button" onClick={onClose}>Cancel</button>
          <button className="btn-primary" type="submit">Create</button>
        </div>
      </form>
    </ModalFrame>
  );
}
