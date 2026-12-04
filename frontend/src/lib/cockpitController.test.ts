import { describe, expect, it } from 'vitest';
import { createCockpitController } from './cockpitController';

describe('CockpitController', () => {
  it('hydrates demo fixtures with a pending step-up card, ask cards, and verified trail', async () => {
    const ctrl = createCockpitController({ nowMs: () => Date.parse('2026-12-10T17:00:00.000Z') });
    await ctrl.init();
    const vm = ctrl.getSnapshot();

    expect(vm.state.sessions.length).toBeGreaterThanOrEqual(4);
    expect(vm.pendingCount).toBeGreaterThanOrEqual(3);
    expect(vm.state.cards.some((c) => c.kind === 'step-up' && c.status === 'pending')).toBe(true);
    expect(vm.state.cards.some((c) => c.kind === 'ask' && c.status === 'pending')).toBe(true);
    expect(vm.telemetry.trailVerification.valid).toBe(true);
    expect(vm.telemetry.trailVerification.checkedCount).toBeGreaterThanOrEqual(5);
  });

  it('allocates a brand-new halftone background and unique Slack handle for every new agent', async () => {
    const ctrl = createCockpitController();
    await ctrl.init();
    const beforeBgs = new Set(ctrl.getSnapshot().state.sessions.map((s) => s.backgroundIndex));
    const a = ctrl.createAgent({ name: 'CI Medic', crewTemplate: 'ci-medic' });
    const b = ctrl.createAgent({ name: 'CI Medic', crewTemplate: 'ci-medic' });

    expect(beforeBgs.has(a.backgroundIndex)).toBe(false);
    expect(a.backgroundIndex).not.toBe(b.backgroundIndex);
    expect(a.slackHandle).toBe('@pong-ci-medic');
    expect(b.slackHandle).toBe('@pong-ci-medic-2');
  });

  it('approves step-up once, appends verified trail proof, and refuses replay', async () => {
    const ctrl = createCockpitController({ nowMs: () => Date.parse('2026-12-10T17:01:00.000Z') });
    await ctrl.init();
    const stepUp = ctrl.getSnapshot().state.cards.find((c) => c.kind === 'step-up');
    expect(stepUp).toBeDefined();

    const first = await ctrl.approveStepUp(stepUp!.id);
    expect(first.ok).toBe(true);
    expect(ctrl.getSnapshot().telemetry.trailVerification.valid).toBe(true);

    const replay = await ctrl.approveStepUp(stepUp!.id);
    expect(replay.ok).toBe(false);
  });

  it('replays hijack fixture, runs 5/5 bypass refusals, detects trail tampering, and routes Slack @mentions', async () => {
    const ctrl = createCockpitController({ nowMs: () => Date.parse('2026-12-10T17:02:00.000Z') });
    await ctrl.init();

    const hijack = await ctrl.triggerHijackDemo();
    expect(hijack.outOfScopeDenied).toBe(true);
    expect(hijack.stepUpCard?.dangerFlags).toContain('weaker-sign-on-rule');

    const bypass = await ctrl.runBypassTests();
    expect(bypass).toHaveLength(5);
    expect(bypass.every((r) => r.refused)).toBe(true);

    const tampered = await ctrl.toggleTrailTamperDemo();
    expect(tampered.valid).toBe(false);
    const restored = await ctrl.toggleTrailTamperDemo();
    expect(restored.valid).toBe(true);

    const slackEvent = ctrl.simulateSlackMention({
      handle: '@pong-demo-builder',
      channel: '#pong-demo',
      senderName: 'Maya',
      text: 'build a retail bank tenant',
    });
    expect(slackEvent.status).toBe('routed');
    expect(ctrl.getSnapshot().state.slackMentions).toHaveLength(1);

    const disallowed = ctrl.simulateSlackMention({
      handle: '@pong-demo-builder',
      channel: '#unapproved-channel',
      senderName: 'Maya',
      text: 'should be blocked by channel allowlist',
    });
    expect(disallowed.status).toBe('disabled');
  });

  it('compacts reclaimable context slices cleanly', async () => {
    const ctrl = createCockpitController();
    await ctrl.init();
    const before = ctrl.getSnapshot().telemetry.contextSlices.reduce((sum, s) => sum + s.tokens, 0);
    const freed = ctrl.compactContext();
    const after = ctrl.getSnapshot().telemetry.contextSlices.reduce((sum, s) => sum + s.tokens, 0);
    expect(freed).toBeGreaterThan(30_000);
    expect(after).toBe(before - freed);
  });
});
