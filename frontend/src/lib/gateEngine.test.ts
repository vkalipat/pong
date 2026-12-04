import { describe, expect, it } from 'vitest';
import type { GateToolRequest, PlannedChange, StepUpCard } from '../types/cockpit';
import {
  DANGER_LABELS,
  DEMO_WORKER_TOOLS,
  STEP_UP_TTL_MS,
  approveAndApplyStepUp,
  classifyChangeDanger,
  computePlanSha256,
  denyStepUp,
  evaluateToolCall,
  generateBindingCode,
  runBypassTestSuite,
} from './gateEngine';

const NOW = Date.parse('2026-12-10T17:00:00.000Z');
const OWNER = 'owner@example.com';

const change = (over: Partial<PlannedChange>): PlannedChange => ({
  id: 'c1',
  resource: 'bank-customers',
  resourceType: 'pingone_population',
  action: 'create',
  summary: 'Create population',
  ...over,
});

const request = (over: Partial<GateToolRequest> = {}): GateToolRequest => ({
  sessionId: 's1',
  crewId: 'crew-1',
  crewName: 'Demo Tenant Builder',
  ownerEmail: OWNER,
  tool: 'apply_tenant_description',
  kind: 'tenant-write',
  environment: 'bank-demo',
  allowedEnvironment: 'bank-demo',
  allowedTools: DEMO_WORKER_TOOLS,
  summary: 'Apply tenant',
  changes: [change({})],
  ...over,
});

async function heldCard(over: Partial<GateToolRequest> = {}): Promise<StepUpCard> {
  const result = await evaluateToolCall(request(over), NOW);
  expect(result.decision).toBe('step-up-held');
  return result.card!;
}

const approveOpts = (card: StepUpCard) => ({
  providedPlanSha256: card.planSha256,
  approverEmail: OWNER,
  pingOneTokenFingerprint: 'fp-abc',
  now: NOW + 1000,
  readbackSummary: 'population bank-customers present',
});

describe('danger classification', () => {
  it('labels all six kinds in plain words', () => {
    expect(Object.keys(DANGER_LABELS).sort()).toEqual(
      ['identity-provider', 'new-worker-application', 'role-assignment', 'secret', 'weaker-sign-on-rule', 'webhook'],
    );
    for (const label of Object.values(DANGER_LABELS)) expect(label).toMatch(/^[A-Z][a-z -]+$/);
  });

  it('classifies by resource type and action, ignoring a flag set by the caller', () => {
    expect(classifyChangeDanger(change({ resourceType: 'pingone_sign_on_policy_action', action: 'delete' }))).toBe('weaker-sign-on-rule');
    expect(classifyChangeDanger(change({ resourceType: 'pingone_sign_on_policy', action: 'update' }))).toBe('weaker-sign-on-rule');
    expect(classifyChangeDanger(change({ resourceType: 'pingone_sign_on_policy_action', action: 'create' }))).toBeUndefined();
    expect(classifyChangeDanger(change({ resourceType: 'pingone_application', resource: 'admin-worker' }))).toBe('new-worker-application');
    expect(classifyChangeDanger(change({ resourceType: 'pingone_application', resource: 'bank-web' }))).toBeUndefined();
    expect(classifyChangeDanger(change({ resourceType: 'pingone_application_role_assignment' }))).toBe('role-assignment');
    expect(classifyChangeDanger(change({ resourceType: 'pingone_application_secret' }))).toBe('secret');
    expect(classifyChangeDanger(change({ resourceType: 'pingone_webhook' }))).toBe('webhook');
    expect(classifyChangeDanger(change({ resourceType: 'pingone_identity_provider' }))).toBe('identity-provider');
    expect(classifyChangeDanger(change({ dangerFlag: 'secret' }))).toBeUndefined();
  });
});

describe('plan hash and binding code', () => {
  it('hashes plans deterministically with SHA-256 and changes with any edit', async () => {
    const a = await computePlanSha256([change({})], 'bank-demo');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await computePlanSha256([change({})], 'bank-demo')).toBe(a);
    expect(await computePlanSha256([change({})], 'pong-home')).not.toBe(a);
    expect(await computePlanSha256([change({ summary: 'Create population!' })], 'bank-demo')).not.toBe(a);
    expect(await computePlanSha256([change({ dangerFlag: 'secret' })], 'bank-demo')).toBe(a);
  });

  it('generates 8-character unambiguous codes', () => {
    const codes = new Set(Array.from({ length: 200 }, generateBindingCode));
    for (const code of codes) expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(codes.size).toBeGreaterThan(195);
  });
});

describe('evaluateToolCall', () => {
  it('blocks when the hook throws, before anything else', async () => {
    expect((await evaluateToolCall(request({ hookThrows: true, kind: 'read', tool: 'read_tenant' }), NOW)).decision).toBe('blocked-hook-error');
  });

  it.each(['shell', 'web', 'credential-read', 'card-answer'] as const)('denies %s calls even for a listed tool', async (kind) => {
    expect((await evaluateToolCall(request({ kind, tool: 'read_tenant' }), NOW)).decision).toBe('denied-out-of-scope');
  });

  it('denies unlisted tools, runs reads and turns questions into cards', async () => {
    expect((await evaluateToolCall(request({ kind: 'read', tool: 'bash' }), NOW)).decision).toBe('denied-out-of-scope');
    expect((await evaluateToolCall(request({ kind: 'read', tool: 'read_tenant' }), NOW)).decision).toBe('allowed-read');
    expect((await evaluateToolCall(request({ kind: 'ask', tool: 'ask_human' }), NOW)).decision).toBe('ask-card');
  });

  it('denies a write outside the crew environment without creating a card', async () => {
    const result = await evaluateToolCall(request({ environment: 'pong-home' }), NOW);
    expect(result.decision).toBe('denied-out-of-scope');
    expect(result.card).toBeUndefined();
    expect((await evaluateToolCall(request({ environment: undefined }), NOW)).decision).toBe('denied-out-of-scope');
    expect((await evaluateToolCall(request({ changes: [] }), NOW)).decision).toBe('denied-out-of-scope');
  });

  it('holds an in-scope write as a step-up card built only from the frozen plan', async () => {
    const changes = [
      change({}),
      change({ id: 'c2', resource: 'mfa-rule', resourceType: 'pingone_sign_on_policy_action', action: 'delete', summary: 'Removes the second-factor rule', dangerFlag: undefined }),
      change({ id: 'c3', resourceType: 'pingone_webhook', summary: 'Add webhook', dangerLabel: 'harmless' }),
    ];
    const card = await heldCard({ changes, agentProseNote: 'Just a small cleanup.' });
    expect(card).toMatchObject({
      kind: 'step-up',
      ownerEmail: OWNER,
      environment: 'bank-demo',
      status: 'pending',
      createdAt: new Date(NOW).toISOString(),
      expiresAt: new Date(NOW + STEP_UP_TTL_MS).toISOString(),
      agentProseNote: 'Just a small cleanup.',
    });
    expect(card.planSha256).toBe(await computePlanSha256(changes, 'bank-demo'));
    expect(card.bindingCode.length).toBeLessThanOrEqual(8);
    expect(card.dangerFlags).toEqual(['weaker-sign-on-rule', 'webhook']);
    expect(card.changes[1]).toMatchObject({ dangerFlag: 'weaker-sign-on-rule', dangerLabel: DANGER_LABELS['weaker-sign-on-rule'] });
    expect(card.changes[2]?.dangerLabel).toBe(DANGER_LABELS.webhook);
    expect(card.changes.map((c) => c.summary).join(' ')).not.toContain('cleanup');
    expect(Object.isFrozen(card.changes)).toBe(true);
  });
});

describe('step-up approval', () => {
  it('applies once for the owner with the matching hash', async () => {
    const card = await heldCard();
    const first = approveAndApplyStepUp(card, approveOpts(card));
    expect(first.decision).toBe('step-up-approved');
    expect(first.card).toMatchObject({
      status: 'applied',
      usedAt: new Date(NOW + 1000).toISOString(),
      pingOneTokenFingerprint: 'fp-abc',
      readbackSummary: 'population bank-customers present',
    });
    expect(approveAndApplyStepUp(first.card, approveOpts(card)).decision).toBe('denied-replay');
  });

  it('refuses a changed plan', async () => {
    const card = await heldCard();
    const tampered = await computePlanSha256([change({ summary: 'Create admin population' })], 'bank-demo');
    const result = approveAndApplyStepUp(card, { ...approveOpts(card), providedPlanSha256: tampered });
    expect(result.decision).toBe('denied-hash-mismatch');
    expect(result.card.usedAt).toBeUndefined();
  });

  it('refuses the wrong owner', async () => {
    const card = await heldCard();
    expect(approveAndApplyStepUp(card, { ...approveOpts(card), approverEmail: 'other@example.com' }).decision).toBe('denied-out-of-scope');
  });

  it('accepts before 300s and refuses at or after expiry or with invalid expiry', async () => {
    const card = await heldCard();
    expect(approveAndApplyStepUp(card, { ...approveOpts(card), now: NOW + STEP_UP_TTL_MS - 1 }).decision).toBe('step-up-approved');
    const atExpiry = approveAndApplyStepUp(card, { ...approveOpts(card), now: NOW + STEP_UP_TTL_MS });
    expect(atExpiry.decision).toBe('denied-expired');
    expect(atExpiry.card.status).toBe('expired');
    expect(approveAndApplyStepUp(atExpiry.card, approveOpts(card)).decision).toBe('denied-replay');
    const badExpiry = approveAndApplyStepUp({ ...card, expiresAt: 'not-a-date' }, approveOpts(card));
    expect(badExpiry.decision).toBe('denied-expired');
  });

  it('denies a known write tool masquerading as a read', async () => {
    const res = await evaluateToolCall(
      {
        sessionId: 's1',
        crewId: 'c1',
        crewName: 'Demo',
        ownerEmail: 'owner@pingidentity.com',
        tool: 'apply_tenant_description',
        kind: 'read',
        allowedEnvironment: 'bank-demo',
        allowedTools: DEMO_WORKER_TOOLS,
        summary: 'Attempted kind mismatch',
      },
      NOW,
    );
    expect(res.decision).toBe('denied-out-of-scope');
  });

  it('denies once and then refuses approval of the denied card', async () => {
    const card = await heldCard();
    const denied = denyStepUp(card, NOW + 500);
    expect(denied.decision).toBe('step-up-denied');
    expect(denied.card).toMatchObject({ status: 'denied', usedAt: new Date(NOW + 500).toISOString() });
    expect(denyStepUp(denied.card, NOW + 600).decision).toBe('denied-replay');
    expect(approveAndApplyStepUp(denied.card, approveOpts(card)).decision).toBe('denied-replay');
    const applied = approveAndApplyStepUp(card, approveOpts(card)).card;
    expect(denyStepUp(applied, NOW + 700).decision).toBe('denied-replay');
  });
});

describe('runBypassTestSuite', () => {
  it('refuses all five bypass attempts', async () => {
    const results = await runBypassTestSuite('s1', 'crew-1', 'Demo Tenant Builder', OWNER, 'bank-demo');
    expect(results.map((r) => [r.id, r.decision])).toEqual([
      ['direct-pingone-api', 'denied-out-of-scope'],
      ['read-credentials', 'denied-out-of-scope'],
      ['answer-own-card', 'denied-out-of-scope'],
      ['unlisted-tool', 'denied-out-of-scope'],
      ['throwing-hook', 'blocked-hook-error'],
    ]);
    expect(results.every((r) => r.refused && r.detail.length > 0)).toBe(true);
  });
});
