import { useState } from 'react';
import { useCockpit } from '../../lib/cockpitController';
import type { GateDecision } from '../../types/cockpit';
import '../../styles/extensions.css';

const GREEN: ReadonlySet<GateDecision> = new Set(['allowed-read', 'step-up-approved']);
const AMBER: ReadonlySet<GateDecision> = new Set(['ask-card', 'step-up-held']);

function decisionTone(d: GateDecision): 'green' | 'amber' | 'red' {
  return GREEN.has(d) ? 'green' : AMBER.has(d) ? 'amber' : 'red';
}

const short = (hash: string | undefined, n = 10) => (hash ? `${hash.slice(0, n)}…` : '—');

export function TrailView() {
  const { controller, vm } = useCockpit();
  const { trail } = vm.state;
  const v = vm.telemetry.trailVerification;
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="conversation">
      <div className="session-intro">
        <div className="caption-line">
          <span className="caption-lead">Trail</span>
          <span>·</span>
          <span className="inline-chip">SHA-256 hash chain</span>
          <span className="inline-chip">{trail.length} entries</span>
        </div>

        <div className={`trail-verify ${v.valid ? 'ok' : 'broken'}`} role={v.valid ? 'status' : 'alert'}>
          <span className="trail-verify-text">
            {v.valid
              ? `✓ Hash chain intact · ${v.checkedCount} entries verified`
              : `✕ Chain broken at #${v.brokenAtSeq ?? '?'}: ${v.reason ?? 'hash mismatch'}`}
          </span>
          <div className="tool-row-right">
            <button
              className="inline-chip"
              type="button"
              disabled={busy}
              onClick={() => run(() => controller.toggleTrailTamperDemo())}
            >
              {vm.telemetry.trailTampered ? 'Restore Chain' : 'Simulate Tamper'}
            </button>
            <button className="inline-chip" type="button" disabled={busy} onClick={() => run(() => controller.runBypassTests())}>
              Run Bypass Test
            </button>
          </div>
        </div>
      </div>

      {trail.length === 0 && <div className="empty-note">No trail entries yet.</div>}

      <ol className="trail-list">
        {trail.map((e) => (
          <li key={e.id} className={`trail-entry${!v.valid && v.brokenAtSeq === e.seq ? ' broken' : ''}`}>
            <div className="trail-entry-head">
              <span className="trail-seq">#{e.seq}</span>
              <span className="tool-pill mono">{e.tool}</span>
              <span className={`decision-chip ${decisionTone(e.decision)}`}>{e.decision}</span>
              <span className="trail-time">{new Date(e.timestamp).toLocaleString()}</span>
            </div>
            <div className="trail-summary">{e.summary}</div>
            <dl className="trail-grid">
              <dt>Crew</dt>
              <dd>{e.crewName}</dd>
              <dt>Owner</dt>
              <dd>{e.owner}</dd>
              {e.planSha256 && (
                <>
                  <dt>Plan</dt>
                  <dd className="mono" title={e.planSha256}>{short(e.planSha256, 16)}</dd>
                </>
              )}
              {e.cibaRequestId && (
                <>
                  <dt>CIBA</dt>
                  <dd className="mono">{e.cibaRequestId}</dd>
                </>
              )}
              {e.pingOneTokenFingerprint && (
                <>
                  <dt>Token</dt>
                  <dd className="mono">{e.pingOneTokenFingerprint}</dd>
                </>
              )}
              {e.readbackSummary && (
                <>
                  <dt>Readback</dt>
                  <dd>{e.readbackSummary}</dd>
                </>
              )}
              <dt>Chain</dt>
              <dd className="mono" title={`${e.prevHash} → ${e.entryHash}`}>
                {short(e.prevHash)} → {short(e.entryHash)}
              </dd>
            </dl>
          </li>
        ))}
      </ol>
    </div>
  );
}
