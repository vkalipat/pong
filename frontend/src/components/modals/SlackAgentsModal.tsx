import { useState } from 'react';
import { useCockpit } from '../../lib/cockpitController';
import { getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { generateSlackAppManifest } from '../../lib/slackIntegration';
import type { SlackAgentBinding } from '../../types/cockpit';
import { CopyButton, ModalFrame } from './OrgSetupModal';
import { PixelSelect } from '../widgets/PixelGridPopover';
import '../../styles/extensions.css';

const parseChannels = (raw: string) =>
  raw
    .split(/[\s,]+/)
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => (c.startsWith('#') ? c : `#${c}`));

function ChannelsInput({ binding, onCommit }: { binding: SlackAgentBinding; onCommit: (channels: string[]) => void }) {
  const joined = binding.channels.join(', ');
  const [draft, setDraft] = useState(joined);
  const commit = () => {
    const next = parseChannels(draft);
    if (next.join(', ') !== joined) onCommit(next);
    setDraft(next.join(', '));
  };
  return (
    <input
      className="field-input mono"
      value={draft}
      aria-label={`Channels for ${binding.handle}`}
      placeholder="Any channel"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
      }}
    />
  );
}

export function SlackAgentsModal({ onClose }: { onClose: () => void }) {
  const { controller, vm } = useCockpit();
  const { slackBindings, slackMentions, slackWorkspace, sessions, orgConfig } = vm.state;
  const nameOf = (agentId: string) => {
    const s = sessions.find((x) => x.id === agentId);
    return s ? getHalftoneByIndex(s.backgroundIndex).title : agentId;
  };

  const [pickedHandle, setHandle] = useState(vm.activeSlackBinding?.handle ?? slackBindings[0]?.handle ?? '');
  // Falls back if the picked handle is gone or bindings arrived after the modal opened.
  const handle = slackBindings.some((b) => b.handle === pickedHandle)
    ? pickedHandle
    : (vm.activeSlackBinding?.handle ?? slackBindings[0]?.handle ?? '');
  const selected = slackBindings.find((b) => b.handle === handle);
  const channelOptions = selected?.channels.length ? selected.channels : slackWorkspace.defaultChannels;
  const [channel, setChannel] = useState(channelOptions[0] ?? '#pong-demo');
  const [sender, setSender] = useState(orgConfig.userDisplayName || 'Demo Owner');
  const [text, setText] = useState('can you build the retail bank demo tenant in bank-demo?');

  const manifest = generateSlackAppManifest(slackWorkspace, slackBindings);
  const recent = [...slackMentions].reverse().slice(0, 6);

  const pickHandle = (next: string) => {
    setHandle(next);
    const b = slackBindings.find((x) => x.handle === next);
    const opts = b?.channels.length ? b.channels : slackWorkspace.defaultChannels;
    setChannel(opts[0] ?? '#pong-demo');
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([manifest.yaml], { type: 'application/x-yaml' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'pong-slack-manifest.yaml';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  return (
    <ModalFrame
      title="Slack @ Agents"
      subtitle={`${slackWorkspace.appName} app · ${slackWorkspace.workspaceDomain || 'workspace not connected'} · ${slackWorkspace.transportMode}`}
      wide
      onClose={onClose}
    >
      <section className="modal-section">
        <h3 className="section-title">Agent handles</h3>
        <div className="row-list">
          {slackBindings.map((b) => (
            <div key={b.agentId} className="slack-row">
              <div className="slack-row-id">
                <span className="mono strong">{b.handle}</span>
                <span className="card-meta">{nameOf(b.agentId)}</span>
              </div>
              <CopyButton text={b.handle} />
              <label className="toggle-row">
                <input
                  type="checkbox"
                  className="toggle"
                  checked={b.enabled}
                  onChange={(e) => controller.updateSlackBinding(b.agentId, { enabled: e.target.checked })}
                />
                <span>{b.enabled ? 'On' : 'Off'}</span>
              </label>
              <ChannelsInput
                key={b.channels.join(',')}
                binding={b}
                onCommit={(channels) => controller.updateSlackBinding(b.agentId, { channels })}
              />
              <span className="tool-pill mono" title="Mentions routed or recorded">{b.mentionCount} @</span>
              <span className="check-badge ok" title="Cannot be removed">PingOne Gate Required</span>
            </div>
          ))}
          {slackBindings.length === 0 && <div className="empty-note">No agents yet.</div>}
        </div>
      </section>

      <section className="modal-section">
        <h3 className="section-title">Mention simulator</h3>
        <div className="field-grid">
          <div className="field">
            <span className="field-label">Agent handle</span>
            <PixelSelect
              label="Agent handle"
              className="field-input mono"
              value={handle}
              options={slackBindings.map((b) => ({ value: b.handle, label: b.handle }))}
              onChange={pickHandle}
            />
          </div>
          <label className="field">
            <span className="field-label">Channel</span>
            <input
              className="field-input mono"
              list="pong-slack-channels"
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
            />
            <datalist id="pong-slack-channels">
              {channelOptions.map((c) => <option key={c} value={c} />)}
            </datalist>
          </label>
          <label className="field">
            <span className="field-label">Sender</span>
            <input className="field-input" value={sender} onChange={(e) => setSender(e.target.value)} />
          </label>
        </div>
        <label className="field">
          <span className="field-label">Message</span>
          <textarea className="field-input field-textarea" rows={2} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <div className="badge-row">
          <button
            className="btn-primary"
            type="button"
            disabled={!handle || !text.trim() || !channel.trim()}
            onClick={() => controller.simulateSlackMention({ handle, channel: channel.trim(), senderName: sender.trim() || 'Someone', text })}
          >
            Send @mention
          </button>
        </div>
        {recent.length > 0 && (
          <div className="row-list">
            {recent.map((m) => (
              <div key={m.id} className="list-row">
                <span className={`check-badge ${m.status === 'routed' ? 'ok' : 'err'}`}>{m.status}</span>
                <span className="mono strong">{m.handle || '(no handle)'}</span>
                <span className="tool-pill mono">{m.channel}</span>
                <span className="list-row-grow muted">{m.senderName}: {m.text}</span>
                <span className="message-time">{new Date(m.timestamp).toLocaleTimeString()}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="modal-section">
        <h3 className="section-title">Slack app manifest</h3>
        <pre className="manifest-pre">{manifest.yaml}</pre>
        <div className="badge-row">
          <CopyButton text={manifest.yaml} label="Copy YAML" />
          <button className="compact-btn" type="button" onClick={download}>Download .yaml</button>
        </div>
      </section>
    </ModalFrame>
  );
}
