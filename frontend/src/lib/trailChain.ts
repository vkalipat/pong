// Hash-chained audit trail (SPEC-cockpit-draft2.md §8 Trail, §13 #4).
// Each entry's hash covers every field plus the previous entry's hash, so editing,
// deleting or reordering any entry breaks verification from that point on.
// Limit: truncating entries off the tail leaves a valid shorter chain; anchor the
// head hash elsewhere (e.g. beside the PingOne request id) to detect that.
import type { TrailEntry, TrailVerificationResult } from '../types/cockpit';

export const GENESIS_HASH = '0'.repeat(64);

export type TrailEntryWithoutHash = Omit<TrailEntry, 'entryHash'>;
export type TrailEntryInput = Omit<TrailEntry, 'seq' | 'prevHash' | 'entryHash'>;

// Fixed field order: the canonical form never depends on object key order.
const HASHED_FIELDS = [
  'seq',
  'id',
  'timestamp',
  'crewId',
  'crewName',
  'owner',
  'tool',
  'summary',
  'planSha256',
  'decision',
  'cibaRequestId',
  'pingOneTokenFingerprint',
  'readbackSummary',
  'prevHash',
] as const satisfies readonly (keyof TrailEntryWithoutHash)[];

export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Deterministic JSON: fields in fixed order, absent optional fields as null. */
export function canonicalTrailJson(entry: TrailEntryWithoutHash): string {
  const ordered: Record<string, unknown> = {};
  for (const field of HASHED_FIELDS) ordered[field] = entry[field] ?? null;
  return JSON.stringify(ordered);
}

export function computeEntryHash(entry: TrailEntryWithoutHash): Promise<string> {
  return sha256Hex(canonicalTrailJson(entry));
}

export async function appendTrailEntry(
  chain: readonly TrailEntry[],
  input: TrailEntryInput,
): Promise<readonly TrailEntry[]> {
  const last = chain[chain.length - 1];
  const withoutHash: TrailEntryWithoutHash = {
    ...input,
    seq: last ? last.seq + 1 : 1,
    prevHash: last ? last.entryHash : GENESIS_HASH,
  };
  const entry: TrailEntry = Object.freeze({ ...withoutHash, entryHash: await computeEntryHash(withoutHash) });
  return Object.freeze([...chain, entry]);
}

export async function verifyTrailChain(chain: readonly TrailEntry[]): Promise<TrailVerificationResult> {
  let prevHash = GENESIS_HASH;
  for (const [index, entry] of chain.entries()) {
    const broken = (reason: string): TrailVerificationResult => ({
      valid: false,
      checkedCount: index,
      brokenAtSeq: entry.seq,
      reason,
    });
    if (entry.seq !== index + 1) {
      return broken(`Entry at position ${index + 1} has seq ${entry.seq}: an entry was removed or reordered.`);
    }
    if (entry.prevHash !== prevHash) {
      return broken(`Entry ${entry.seq} does not link to the entry before it.`);
    }
    const { entryHash, ...withoutHash } = entry;
    if ((await computeEntryHash(withoutHash)) !== entryHash) {
      return broken(`Entry ${entry.seq} was changed after it was written.`);
    }
    prevHash = entryHash;
  }
  return { valid: true, checkedCount: chain.length };
}
