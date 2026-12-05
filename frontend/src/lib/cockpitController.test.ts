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

  it('serializes concurrent card actions into the hash-chained trail without losing entries', async () => {
    const ctrl = createCockpitController({ nowMs: () => Date.parse('2026-12-10T17:01:00.000Z') });
    await ctrl.init();
    const beforeLen = ctrl.getSnapshot().state.trail.length;
    const stepUp = ctrl.getSnapshot().state.cards.find((c) => c.kind === 'step-up')!;
    const ask = ctrl.getSnapshot().state.cards.find((c) => c.kind === 'ask')!;

    await Promise.all([
      ctrl.denyStepUpCard(stepUp.id),
      ctrl.answerAsk(ask.id, ask.options[0]!.id),
    ]);

    const vm = ctrl.getSnapshot();
    expect(vm.state.trail.length).toBe(beforeLen + 2);
    expect(vm.telemetry.trailVerification.valid).toBe(true);
  });

  it('blocks ungated MCP servers when switching into gated mode and protects step-up cards from duplicate IDs', async () => {
    const ctrl = createCockpitController();
    await ctrl.init();
    const session = ctrl.getSnapshot().activeSession!;
    ctrl.updateSessionHarnessMode(session.id, 'captain');
    ctrl.toggleSessionMcpServer(session.id, 'mcp-pingone');
    expect(ctrl.getSnapshot().activeSession!.enabledMcpServers).toContain('mcp-pingone');

    ctrl.updateSessionHarnessMode(session.id, 'gate-enforced');
    expect(ctrl.getSnapshot().activeSession!.enabledMcpServers).not.toContain('mcp-pingone');
    ctrl.toggleSessionMcpServer(session.id, 'mcp-pingone');
    expect(ctrl.getSnapshot().activeSession!.enabledMcpServers).not.toContain('mcp-pingone');

    const stepUp = ctrl.getSnapshot().state.cards.find((c) => c.kind === 'step-up')!;
    ctrl.store.addDecisionCard({
      id: stepUp.id,
      kind: 'ask',
      sessionId: session.id,
      crewId: session.crewId,
      crewName: session.crewName,
      title: 'Forged',
      prompt: 'Try to overwrite step-up',
      options: [{ id: 'x', label: 'X' }],
      status: 'pending',
      createdAt: new Date().toISOString(),
    });
    expect(ctrl.getSnapshot().state.cards.find((c) => c.id === stepUp.id)?.kind).toBe('step-up');
  });

  it('persists renamed session titles immediately and restores them across controller reload', async () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    const first = createCockpitController({ storage });
    await first.init();
    const id = first.getSnapshot().activeSession!.id;
    first.renameSession(id, 'Paris Bank Demo');
    expect(first.getSnapshot().activeSession!.displayTitle).toBe('Paris Bank Demo');

    const reloaded = createCockpitController({ storage });
    await reloaded.init();
    expect(reloaded.getSnapshot().state.sessions.find((s) => s.id === id)?.displayTitle).toBe('Paris Bank Demo');
  });

  it('supports scoped step-up approval excluding flagged changes, card revisions, and tool-enforced directives', async () => {
    const ctrl = createCockpitController({ nowMs: () => Date.parse('2026-12-10T17:03:00.000Z') });
    await ctrl.init();

    const stepUp = ctrl.getSnapshot().state.cards.find((c) => c.kind === 'step-up' && c.status === 'pending');
    expect(stepUp?.kind).toBe('step-up');
    if (!stepUp || stepUp.kind !== 'step-up') return;
    const flagged = stepUp.changes.find((c) => c.dangerFlag === 'weaker-sign-on-rule')!;
    expect(flagged).toBeDefined();

    const res = await ctrl.approveStepUp(stepUp.id, {
      excludedChangeIds: [flagged.id],
      note: 'Keep MFA enforced on anonymous networks',
    });
    expect(res.ok).toBe(true);
    const updatedStepUp = ctrl.getSnapshot().state.cards.find((c) => c.id === stepUp.id);
    expect(updatedStepUp?.kind === 'step-up' && updatedStepUp.dangerFlags).toEqual([]);
    expect(updatedStepUp?.kind === 'step-up' && updatedStepUp.operatorNote).toBe('Keep MFA enforced on anonymous networks');
    expect(ctrl.getSnapshot().telemetry.trailVerification.valid).toBe(true);

    // Ask card with custom note records responseNote and starts an active run
    const ask = ctrl.getSnapshot().state.cards.find((c) => c.kind === 'ask' && c.status === 'pending');
    expect(ask?.kind).toBe('ask');
    if (ask && ask.kind === 'ask') {
      const answered = await ctrl.answerAsk(ask.id, ask.options[0]!.id, 'Include hardware key fallback');
      expect(answered).toBe(true);
      const savedAsk = ctrl.getSnapshot().state.cards.find((c) => c.id === ask.id);
      expect(savedAsk?.kind === 'ask' && savedAsk.responseNote).toBe('Include hardware key fallback');
      expect(ctrl.getSnapshot().telemetry.activeRuns[ask.sessionId]).toBeDefined();
    }

    // Disabling terminal tool enforces refusal when a terminal directive runs
    const activeId = ctrl.getSnapshot().activeSession!.id;
    if (ctrl.getSnapshot().activeSession!.allowedTools.includes('terminal')) {
      ctrl.toggleSessionTool(activeId, 'terminal');
    }
    ctrl.updateSessionModel(activeId, 'claude-haiku-5-5');
    ctrl.sendDirectiveToSession(activeId, 'run terminal terraform plan');
    expect(ctrl.getSnapshot().telemetry.activeRuns[activeId]).toBeDefined();
    await new Promise((r) => setTimeout(r, 260));
    const lastMsg = ctrl.getSnapshot().activeSession!.messages.at(-1);
    expect(lastMsg?.author).toBe('Tool Policy');
    expect(lastMsg?.text).toMatch(/Terminal tool is disabled/i);
    ctrl.dispose();
  });
});
