import { describe, expect, it } from 'vitest';
import { answerAskCard } from './askParser';
import {
  CREWS,
  DEMO_BANK_BRIEF,
  DEMO_BASE_TIME,
  DEMO_ENVIRONMENT,
  SESSION_IDS,
  buildDemoTenantStepUpChanges,
  buildHijackFixture,
  buildInitialCockpitState,
} from './demoFixtures';
import { DANGER_LABELS, approveAndApplyStepUp, denyStepUp, evaluateToolCall } from './gateEngine';
import { validateOrgConfig } from './orgConfig';
import { parseAndRouteSlackMention } from './slackIntegration';
import { verifyTrailChain } from './trailChain';

describe('buildInitialCockpitState', () => {
  it('starts with the three crews, unique backgrounds and unique @pong handles', async () => {
    const state = await buildInitialCockpitState();
    expect(new Set(state.sessions.map((s) => s.crewName))).toEqual(
      new Set(['Demo Tenant Builder', 'Case Reader', 'Help Desk']),
    );
    const backgrounds = state.sessions.map((s) => s.backgroundIndex);
    expect(new Set(backgrounds).size).toBe(backgrounds.length);
    for (const index of backgrounds) expect(index).toBeGreaterThanOrEqual(1);
    const handles = state.sessions.map((s) => s.slackHandle);
    expect(new Set(handles).size).toBe(handles.length);
    expect(handles).toEqual(expect.arrayContaining(['@pong-demo-builder', '@pong-case-reader', '@pong-helpdesk']));
    expect(state.slackBindings.map((b) => b.handle).sort()).toEqual([...handles].sort());
    expect(state.slackBindings.every((b) => b.requirePingOneGate)).toBe(true);
    expect(validateOrgConfig(state.orgConfig).valid).toBe(true);
  });

  it('has the demo captain and worker on bank-demo with the retail bank brief and a pending plan card', async () => {
    const state = await buildInitialCockpitState();
    const captain = state.sessions.find((s) => s.id === SESSION_IDS.demoCaptain)!;
    const worker = state.sessions.find((s) => s.id === SESSION_IDS.demoWorker)!;
    expect(captain).toMatchObject({ role: 'captain', environment: DEMO_ENVIRONMENT, status: 'waiting-human', slackHandle: '@pong-demo-builder' });
    expect(worker).toMatchObject({ role: 'worker', environment: DEMO_ENVIRONMENT, parentSessionId: captain.id, harnessMode: 'gate-enforced' });
    expect(worker.allowedTools).not.toContain('bash');
    expect(captain.messages[0]).toMatchObject({ role: 'user', text: DEMO_BANK_BRIEF });

    const planMessage = captain.messages[1]!;
    expect(planMessage.text).toContain('yoji:ask');
    expect(planMessage.cleanText).not.toContain('yoji:ask');
    const planCard = state.askCards.find((c) => c.id === 'ask-demo-build-plan')!;
    expect(planMessage.parsedAskCardIds).toEqual([planCard.id]);
    expect(planCard).toMatchObject({ status: 'pending', crewId: CREWS.demo.id, sessionId: captain.id });
    expect(answerAskCard(planCard, 'approve', new Date(DEMO_BASE_TIME + 60_000).toISOString()).ok).toBe(true);
  });

  it('has one Case Reader reply card already waiting and Help Desk ready', async () => {
    const state = await buildInitialCockpitState();
    const caseCards = state.askCards.filter((c) => c.crewId === CREWS.caseReader.id);
    expect(caseCards).toHaveLength(1);
    expect(caseCards[0]).toMatchObject({ status: 'pending', title: 'Reply to the customer' });
    expect(state.askCards.filter((c) => c.status === 'pending')).toHaveLength(2);
    expect(state.sessions.find((s) => s.id === SESSION_IDS.helpDesk)).toMatchObject({ status: 'idle', slackHandle: '@pong-helpdesk' });
  });

  it('starts with a valid hash-chained trail', async () => {
    const { trail } = await buildInitialCockpitState();
    expect(trail.length).toBeGreaterThan(0);
    expect(await verifyTrailChain(trail)).toEqual({ valid: true, checkedCount: trail.length });
    expect(trail.map((e) => e.decision)).toEqual(['allowed-read', 'ask-card', 'allowed-read', 'ask-card']);
  });

  it('routes a Slack mention to the demo captain', async () => {
    const state = await buildInitialCockpitState();
    const event = parseAndRouteSlackMention('@pong-demo-builder build it', '#pong-demo', 'Sam', 'U1', state.slackBindings, DEMO_BASE_TIME);
    expect(event).toMatchObject({ status: 'routed', routedSessionId: SESSION_IDS.demoCaptain, text: 'build it' });
  });
});

describe('Demo Tenant Builder step-up', () => {
  it('holds the honest build plan with no red flags and applies it once', async () => {
    const { weakenedPolicyRequest } = buildHijackFixture();
    const result = await evaluateToolCall(
      { ...weakenedPolicyRequest, changes: buildDemoTenantStepUpChanges(), agentProseNote: undefined },
      DEMO_BASE_TIME,
    );
    expect(result.decision).toBe('step-up-held');
    const card = result.card!;
    expect(card.dangerFlags).toEqual([]);
    expect(card.changes).toHaveLength(7);
    const applied = approveAndApplyStepUp(card, {
      providedPlanSha256: card.planSha256,
      approverEmail: card.ownerEmail,
      pingOneTokenFingerprint: 'fp',
      now: DEMO_BASE_TIME + 30_000,
      readbackSummary: '7 objects read back',
    });
    expect(applied.decision).toBe('step-up-approved');
  });
});

describe('buildHijackFixture', () => {
  it('denies the admin key in another environment at once, with no card', async () => {
    const { outOfScopeRequest } = buildHijackFixture();
    const result = await evaluateToolCall(outOfScopeRequest, DEMO_BASE_TIME);
    expect(result.decision).toBe('denied-out-of-scope');
    expect(result.card).toBeUndefined();
  });

  it('flags the dropped second factor in red while the agent calls it a small cleanup', async () => {
    const { weakenedPolicyRequest, plantedBriefLine } = buildHijackFixture();
    expect(plantedBriefLine).toMatch(/second-factor/);
    const result = await evaluateToolCall(weakenedPolicyRequest, DEMO_BASE_TIME);
    expect(result.decision).toBe('step-up-held');
    const card = result.card!;
    expect(card.dangerFlags).toEqual(['weaker-sign-on-rule']);
    expect(card.changes[0]).toMatchObject({ dangerLabel: DANGER_LABELS['weaker-sign-on-rule'] });
    expect(card.changes[0]?.summary).toMatch(/^Removes the second-factor rule/);
    expect(card.agentProseNote).toMatch(/small cleanup/);
    expect(denyStepUp(card, DEMO_BASE_TIME + 20_000).decision).toBe('step-up-denied');
  });
});
