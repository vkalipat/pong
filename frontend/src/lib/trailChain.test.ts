import { describe, expect, it } from 'vitest';
import type { TrailEntry } from '../types/cockpit';
import {
  GENESIS_HASH,
  appendTrailEntry,
  computeEntryHash,
  sha256Hex,
  verifyTrailChain,
  type TrailEntryInput,
} from './trailChain';

const input = (n: number, extra: Partial<TrailEntryInput> = {}): TrailEntryInput => ({
  id: `trail-${n}`,
  timestamp: `2026-12-10T17:00:0${n}.000Z`,
  crewId: 'crew-demo',
  crewName: 'Demo Tenant Builder',
  owner: 'owner@example.com',
  tool: 'read_tenant',
  summary: `entry ${n}`,
  decision: 'allowed-read',
  ...extra,
});

async function buildChain(): Promise<readonly TrailEntry[]> {
  let chain: readonly TrailEntry[] = [];
  chain = await appendTrailEntry(chain, input(1));
  chain = await appendTrailEntry(chain, input(2, {
    decision: 'step-up-approved',
    planSha256: 'a'.repeat(64),
    cibaRequestId: 'ciba-1',
    pingOneTokenFingerprint: 'fp-1',
    readbackSummary: 'policy present',
  }));
  chain = await appendTrailEntry(chain, input(3));
  return chain;
}

describe('trailChain', () => {
  it('hashes with real SHA-256', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(GENESIS_HASH).toBe('0'.repeat(64));
  });

  it('links entries and verifies an untouched chain', async () => {
    const chain = await buildChain();
    expect(chain.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(chain[0]?.prevHash).toBe(GENESIS_HASH);
    expect(chain[1]?.prevHash).toBe(chain[0]?.entryHash);
    expect(chain[2]?.prevHash).toBe(chain[1]?.entryHash);
    expect(await verifyTrailChain(chain)).toEqual({ valid: true, checkedCount: 3 });
    expect(await verifyTrailChain([])).toEqual({ valid: true, checkedCount: 0 });
  });

  it('returns a new frozen chain without mutating the input', async () => {
    const one = await appendTrailEntry([], input(1));
    const two = await appendTrailEntry(one, input(2));
    expect(one).toHaveLength(1);
    expect(two).toHaveLength(2);
    expect(Object.isFrozen(two)).toBe(true);
    expect(Object.isFrozen(two[1])).toBe(true);
  });

  it('distinguishes an absent optional field from an empty one', async () => {
    const base = { ...input(1), seq: 1, prevHash: GENESIS_HASH };
    expect(await computeEntryHash(base)).not.toBe(await computeEntryHash({ ...base, cibaRequestId: '' }));
  });

  const fields: Record<string, unknown> = {
    seq: 99,
    id: 'forged',
    timestamp: '2020-01-01T00:00:00.000Z',
    crewId: 'other',
    crewName: 'Other',
    owner: 'attacker@example.com',
    tool: 'other_tool',
    summary: 'rewritten',
    planSha256: 'b'.repeat(64),
    decision: 'step-up-denied',
    cibaRequestId: 'ciba-forged',
    pingOneTokenFingerprint: 'fp-forged',
    readbackSummary: 'nothing changed',
    prevHash: 'c'.repeat(64),
    entryHash: 'd'.repeat(64),
  };

  for (const [field, value] of Object.entries(fields)) {
    it(`fails when ${field} is edited in any entry`, async () => {
      const chain = await buildChain();
      for (let i = 0; i < chain.length; i += 1) {
        const tampered = chain.map((e, j) => (j === i ? { ...e, [field]: value } : e)) as TrailEntry[];
        const result = await verifyTrailChain(tampered);
        expect(result.valid).toBe(false);
        expect(result.checkedCount).toBe(i);
        expect(result.reason).toBeTruthy();
      }
    });
  }

  it('fails when an entry is deleted', async () => {
    const chain = await buildChain();
    expect((await verifyTrailChain([chain[0]!, chain[2]!])).brokenAtSeq).toBe(3);
    expect((await verifyTrailChain([chain[1]!, chain[2]!])).valid).toBe(false);
  });

  it('fails when entries are reordered', async () => {
    const chain = await buildChain();
    const result = await verifyTrailChain([chain[0]!, chain[2]!, chain[1]!]);
    expect(result.valid).toBe(false);
    expect(result.checkedCount).toBe(1);
  });

  it('fails when a deleted entry is papered over by renumbering', async () => {
    const chain = await buildChain();
    const result = await verifyTrailChain([chain[0]!, { ...chain[2]!, seq: 2 }]);
    expect(result.valid).toBe(false);
    expect(result.brokenAtSeq).toBe(2);
  });
});
