// Tamper-evident SHA-256 hash-chained local audit trail for tool calls and approvals.
import { useState } from 'react';
import { usePong } from '../../lib/pongController';
import { AuditChainCanvas } from '../widgets';
import '../../styles/extensions.css';

const GREEN = new Set(['allowed', 'approved', 'tool-ok']);
const AMBER = new Set(['approval-requested']);

function decisionTone(d: string): 'green' | 'amber' | 'red' {
  return GREEN.has(d) ? 'green' : AMBER.has(d) ? 'amber' : 'red';
}

const short = (hash: string | undefined, n = 10) => (hash ? `${hash.slice(0, n)}…` : '—');

export interface AuditTrailViewProps {
  readonly integrated?: boolean;
}

export function AuditTrailView({ integrated = false }: AuditTrailViewProps = {}) {
  const { controller, vm } = usePong();
  const trail = vm.state.auditTrail;
  const v = vm.auditVerification;
  const [verifying, setVerifying] = useState(false);
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);

  const selectSeq = (seq: number) => {
    setSelectedSeq(seq);
    const el = document.querySelector<HTMLElement>(`[data-trail-seq="${seq}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const onVerify = async () => {
    setVerifying(true);
    try {
      await controller.verifyAudit();
    } finally {
      setVerifying(false);
    }
  };

  const onExport = () => {
    const blob = new Blob([JSON.stringify({ verified: v, entries: trail }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pong-audit-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  return (
    <div className={integrated ? 'ov-trail-wrap' : 'conversation'}>
      <div
        className={`trail-verify ${v.valid ? 'ok' : 'broken'}${integrated ? ' is-integrated' : ''}`}
        role={v.valid ? 'status' : 'alert'}
      >
        <span className="trail-verify-text">
          {verifying
            ? `Verifying hash chain · ${trail.length} entries…`
            : v.valid
              ? `SHA-256 chain intact · ${v.checkedCount} ${v.checkedCount === 1 ? 'entry' : 'entries'}`
              : `Chain broken at #${v.brokenAtSeq ?? '?'}: ${v.reason ?? 'hash mismatch'}`}
        </span>
        <div className="tool-row-right">
          <button className="inline-chip" type="button" disabled={verifying} onClick={() => void onVerify()}>
            Verify
          </button>
          <button className="inline-chip" type="button" disabled={trail.length === 0} onClick={onExport}>
            Export JSON
          </button>
        </div>
      </div>

      {trail.length > 0 && (
        <AuditChainCanvas
          trail={trail}
          verification={v}
          checking={verifying}
          selectedSeq={selectedSeq}
          onSelectSeq={selectSeq}
        />
      )}

      {trail.length === 0 && (
        <div className="ov-empty">No tool calls or approvals recorded yet. Actions appear here as your local agents work.</div>
      )}

      <ol className={integrated ? 'trail-list is-integrated' : 'trail-list'}>
        {[...trail].reverse().map((e) => (
          <li
            key={e.id}
            data-trail-seq={e.seq}
            className={`trail-entry${integrated ? ' is-integrated' : ''}${!v.valid && v.brokenAtSeq === e.seq ? ' broken' : ''}${selectedSeq === e.seq ? ' is-selected' : ''}`}
          >
            <div className="trail-entry-head">
              <span className="trail-seq">#{e.seq}</span>
              <span className="tool-pill mono">{e.tool}</span>
              <span className={`decision-chip ${decisionTone(e.decision)}`}>{e.decision}</span>
              <span className="tool-pill mono">{e.provider}</span>
              <span className="trail-time">{new Date(e.timestamp).toLocaleString()}</span>
            </div>
            <div className="trail-summary">{e.summary}</div>
            <dl className="trail-grid">
              <dt>Workspace</dt>
              <dd className="mono">{e.cwd}</dd>
              {e.actionSha256 && (
                <>
                  <dt>Action</dt>
                  <dd className="mono" title={e.actionSha256}>{short(e.actionSha256, 16)}</dd>
                </>
              )}
              {e.note && (
                <>
                  <dt>Note</dt>
                  <dd>{e.note}</dd>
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
