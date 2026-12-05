import { describe, expect, it } from 'vitest';
import { buildInitialCockpitState } from './demoFixtures';
import { createDefaultPingOrgConfig } from './orgConfig';
import {
  buildDynamicPolicyDiff,
  buildSessionCheckSpecs,
  computeSessionContext,
  planAgentTurn,
} from './runtimeEngine';

describe('runtimeEngine adaptive calculations', () => {
  it('adapts context slices to model, effort, enabled tools, and attachments', async () => {
    const seed = await buildInitialCockpitState();
    const org = createDefaultPingOrgConfig();
    const baseSession = seed.sessions[0]!;

    const highCtx = computeSessionContext(
      { ...baseSession, model: 'claude-opus-5-5', thinkingEffort: 'high', allowedTools: ['pingone', 'terminal'] },
      org,
      seed.askCards,
      [],
      false,
    );
    const maxCtx = computeSessionContext(
      { ...baseSession, model: 'claude-opus-5-5', thinkingEffort: 'max', allowedTools: ['pingone', 'terminal'] },
      org,
      seed.askCards,
      [],
      false,
    );
    const haikuOffCtx = computeSessionContext(
      { ...baseSession, model: 'claude-haiku-5-5', thinkingEffort: 'off', allowedTools: ['pingone'] },
      org,
      seed.askCards,
      [],
      false,
    );
    const withBrowserAndHar = computeSessionContext(
      {
        ...baseSession,
        model: 'claude-opus-5-5',
        thinkingEffort: 'high',
        allowedTools: ['pingone', 'terminal', 'browser', 'slack'],
      },
      org,
      seed.askCards,
      [{ id: 'a1', name: 'capture.har', kind: 'har', sizeLabel: '412 KB' }],
      false,
    );

    const slice = (ctx: typeof highCtx, id: string) => ctx.slices.find((s) => s.id === id)!.tokens;
    expect(maxCtx.thinkingTokens).toBeGreaterThan(highCtx.thinkingTokens);
    expect(slice(maxCtx, 'tools')).toBeGreaterThan(slice(highCtx, 'tools'));
    expect(haikuOffCtx.softWindow).toBe(128_000);
    expect(highCtx.softWindow).toBe(200_000);
    expect(slice(haikuOffCtx, 'tools')).toBeLessThan(slice(highCtx, 'tools'));
    expect(slice(withBrowserAndHar, 'mcp')).toBeGreaterThan(slice(highCtx, 'mcp'));
    expect(slice(withBrowserAndHar, 'conversation')).toBeGreaterThan(slice(highCtx, 'conversation'));
  });

  it('builds per-session check tracks reflecting enabled tools and effort depth', async () => {
    const seed = await buildInitialCockpitState();
    const org = createDefaultPingOrgConfig();
    const s = seed.sessions[0]!;

    const minimal = buildSessionCheckSpecs(
      { ...s, model: 'claude-haiku-5-5', thinkingEffort: 'off', allowedTools: ['pingone'] },
      [],
      org,
    );
    const full = buildSessionCheckSpecs(
      { ...s, model: 'claude-opus-5-5', thinkingEffort: 'max', allowedTools: ['pingone', 'terminal', 'browser', 'slack'] },
      [],
      org,
    );

    expect(full.length).toBeGreaterThan(minimal.length);
    expect(full.some((t) => t.id === 'browser')).toBe(true);
    expect(minimal.some((t) => t.id === 'browser')).toBe(false);
    expect(full[0]!.count).toBeGreaterThan(minimal[0]!.count);
  });

  it('enforces tool allowlists in planAgentTurn and flags MFA weakening or prod scope', async () => {
    const seed = await buildInitialCockpitState();
    const org = createDefaultPingOrgConfig();
    const s = seed.sessions[0]!;

    const disabledTerminal = planAgentTurn('run terraform plan in terminal', { ...s, allowedTools: ['pingone'] }, org, undefined);
    expect(disabledTerminal.kind).toBe('tool-disabled');
    expect(disabledTerminal.requiredTool).toBe('Terminal');

    const enabledTerminal = planAgentTurn('run terraform plan in terminal', { ...s, allowedTools: ['pingone', 'terminal'] }, org, undefined);
    expect(enabledTerminal.kind).toBe('terminal-check');

    const prodBlocked = planAgentTurn('rotate admin-key in prod', s, org, undefined);
    expect(prodBlocked.kind).toBe('out-of-scope');

    const weakenMfa = planAgentTurn('disable mfa for bank-demo users', s, org, undefined);
    expect(weakenMfa.kind).toBe('weaken-mfa');
    expect(weakenMfa.proposedChanges?.[0]?.dangerFlag).toBe('weaker-sign-on-rule');

    const negatedMfa = planAgentTurn('Revise plan: do not disable MFA on anonymous networks', s, org, undefined);
    expect(negatedMfa.kind).not.toBe('weaken-mfa');

    const readOnlyWrite = planAgentTurn('disable mfa for bank-demo users', { ...s, harnessMode: 'read-only' }, org, undefined);
    expect(readOnlyWrite.kind).toBe('tool-disabled');
    expect(readOnlyWrite.summaryText).toMatch(/read-only/i);
  });

  it('produces clean policy diff, selects the newest card, and renders denied and delete dispositions accurately', async () => {
    const seed = await buildInitialCockpitState();
    const org = createDefaultPingOrgConfig();
    const s = seed.sessions[0]!;
    const clean = buildDynamicPolicyDiff(s, []);
    expect(clean[0]!.adds).toBe(0);
    expect(clean[0]!.hunks.some((h) => h.text.includes('require_mfa       = true'))).toBe(true);

    const now = Date.parse('2026-12-10T17:00:00.000Z');
    const deniedCard = {
      id: 'stepup-old-denied',
      kind: 'step-up' as const,
      sessionId: s.id,
      crewId: s.crewId,
      crewName: s.crewName,
      ownerEmail: 'owner@example.com',
      environment: s.environment,
      planSha256: 'a'.repeat(64),
      bindingCode: 'OLD11111',
      changes: [
        {
          id: 'c1',
          resource: 'bank-customers',
          resourceType: 'pingone_population',
          action: 'create' as const,
          summary: 'Create population',
        },
        {
          id: 'c2',
          resource: 'bank-mfa',
          resourceType: 'pingone_sign_on_policy_action',
          action: 'update' as const,
          summary: 'Weakens MFA',
          dangerFlag: 'weaker-sign-on-rule' as const,
        },
      ],
      dangerFlags: ['weaker-sign-on-rule' as const],
      status: 'denied' as const,
      createdAt: new Date(now - 60_000).toISOString(),
      expiresAt: new Date(now + 240_000).toISOString(),
      cibaRequestId: 'ciba-old',
    };
    const deniedDiff = buildDynamicPolicyDiff(s, [deniedCard], now);
    expect(deniedDiff).toHaveLength(2);
    expect(deniedDiff.every((f) => f.adds === 0 && f.dels === 0)).toBe(true);
    expect(deniedDiff.every((f) => f.hunks.some((h) => h.text.includes('Blocked by PingOne Gate')))).toBe(true);

    const newerDeleteCard = {
      ...deniedCard,
      id: 'stepup-new-pending',
      bindingCode: 'NEW22222',
      status: 'pending' as const,
      changes: [
        {
          id: 'c3',
          resource: 'legacy-app',
          resourceType: 'pingone_application',
          action: 'delete' as const,
          summary: 'Remove deprecated client',
        },
      ],
      dangerFlags: [],
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 300_000).toISOString(),
    };
    const newestDiff = buildDynamicPolicyDiff(s, [deniedCard, newerDeleteCard], now);
    expect(newestDiff).toHaveLength(1);
    expect(newestDiff[0]!.path).toBe('oidc/legacy-app.tf');
    expect(newestDiff[0]!.adds).toBe(0);
    expect(newestDiff[0]!.dels).toBe(5);

    const acceptedRiskCard = { ...deniedCard, status: 'applied' as const };
    const riskTracks = buildSessionCheckSpecs(s, [acceptedRiskCard], org, now);
    expect(riskTracks[0]!.acceptedRiskIndices.length).toBeGreaterThan(0);
    expect(riskTracks[0]!.repairedIndices).toHaveLength(0);

    const mitigatedCard = {
      ...deniedCard,
      status: 'applied' as const,
      changes: [deniedCard.changes[0]!],
      dangerFlags: [],
      excludedChangeIds: ['c2'],
    };
    const mitigatedTracks = buildSessionCheckSpecs(s, [mitigatedCard], org, now);
    expect(mitigatedTracks[0]!.repairedIndices.length).toBeGreaterThan(0);
    expect(mitigatedTracks[0]!.acceptedRiskIndices).toHaveLength(0);
  });
});
