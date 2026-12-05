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
  });

  it('produces clean policy diff when no step-up card exists and reflects denied protection', async () => {
    const seed = await buildInitialCockpitState();
    const s = seed.sessions[0]!;
    const clean = buildDynamicPolicyDiff(s, []);
    expect(clean[0]!.adds).toBe(0);
    expect(clean[0]!.hunks.some((h) => h.text.includes('require_mfa       = true'))).toBe(true);
  });
});
