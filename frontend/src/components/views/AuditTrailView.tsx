// Tamper-evident hash-chained PingOne Gate audit trail.
import { useState } from 'react';
import { useCockpit } from '../../lib/cockpitController';
import type { GateDecision } from '../../types/cockpit';
import { AuditChainCanvas } from '../widgets';
import '../../styles/extensions.css';

const GREEN: ReadonlySet<GateDecision> = new Set(['allowed-read', 'step-up-approved']);
const AMBER: ReadonlySet<GateDecision> = new Set(['ask-card', 'step-up-held']);

function decisionTone(d: GateDecision): 'green' | 'amber' | 'red' {
  return GREEN.has(d) ? 'green' : AMBER.has(d) ? 'amber' : 'red';
}

const short = (hash: string | undefined, n = 10) => (hash ? `${hash.slice(0, n)}…` : '—');

export interface AuditTrailViewProps {
  readonly integrated?: boolean;
  readonly onHijackCreated?: () => void;
}

export function AuditTrailView({ integrated = false, onHijackCreated }: AuditTrailViewProps = {}) {
  const { controller, vm } = useCockpit();
  const { trail } = vm.state;
  const v = vm.telemetry.trailVerification;
  const checking = vm.telemetry.trailRevision !== vm.telemetry.verifiedTrailRevision;
  const [busy, setBusy] = useState(false);
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);

  const selectSeq = (seq: number) => {
    setSelectedSeq(seq);
    const el = document.querySelector<HTMLElement>(`[data-trail-seq="${seq}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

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
    <div className={integrated ? 'ov-trail-wrap' : 'conversation'}>
      <div
        className={`trail-verify ${checking ? 'ok' : v.valid ? 'ok' : 'broken'}${integrated ? ' is-integrated' : ''}`}
        role={checking || v.valid ? 'status' : 'alert'}
      >
        <span className="trail-verify-text">
          {checking
            ? `Checking hash chain · ${trail.length} entries…`
            : v.valid
              ? `Hash chain intact · ${v.checkedCount} entries`
              : `Chain broken at #${v.brokenAtSeq ?? '?'}: ${v.reason ?? 'hash mismatch'}`}
        </span>
        <div className="tool-row-right">
          <button
            className="inline-chip"
            type="button"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const res = await controller.triggerHijackDemo();
                if (res.stepUpCard) onHijackCreated?.();
              })
            }
          >
            Hijack
          </button>
          <button
            className="inline-chip"
            type="button"
            disabled={busy}
            onClick={() => run(() => controller.toggleTrailTamperDemo())}
          >
            {vm.telemetry.trailTampered ? 'Restore' : 'Simulate Tamper'}
          </button>
          <button className="inline-chip" type="button" disabled={busy} onClick={() => run(() => controller.runBypassTests())}>
            Bypass Test
          </button>
        </div>
      </div>

      {trail.length > 0 && (
        <AuditChainCanvas
          trail={trail}
          verification={v}
          checking={checking}
          selectedSeq={selectedSeq}
          onSelectSeq={selectSeq}
        />
      )}

      {trail.length === 0 && <div className="empty-note">No audit entries.</div>}

      <ol className={integrated ? 'trail-list is-integrated' : 'trail-list'}>
        {trail.map((e) => (
          <li
            key={e.id}
            data-trail-seq={e.seq}
            className={`trail-entry${integrated ? ' is-integrated' : ''}${!v.valid && v.brokenAtSeq === e.seq ? ' broken' : ''}${selectedSeq === e.seq ? ' is-selected' : ''}`}
          >
            <div className="trail-entry-head">
              <span className="trail-seq">#{e.seq}</span>
              <span className="tool-pill mono">{e.tool}</span>
              <span className={`decision-chip ${decisionTone(e.decision)}`}>{e.decision}</span>
              <span className="trail-time">{new Date(e.timestamp).toLocaleString()}</span>
            </div>
            <div className="trail-summary">{e.summary}</div>
            <dl className="trail-grid">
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
              <dd className="mono" title={`${e.prevHash} -> ${e.entryHash}`}>
                {short(e.prevHash)} / {short(e.entryHash)}
              </dd>
            </dl>
          </li>
        ))}
      </ol>
    </div>
  );
}
