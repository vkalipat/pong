import { describe, expect, it } from 'vitest';
import { createCockpitController } from './cockpitController';
import { computePlanSha256 } from './gateEngine';
import { createMcpServerFromPreset } from './toolRegistry';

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
    const expectedScopedHash = await computePlanSha256(
      stepUp.changes.filter((c) => c.id !== flagged.id),
      stepUp.environment,
    );
    expect(updatedStepUp?.kind === 'step-up' && updatedStepUp.planSha256).toBe(expectedScopedHash);
    expect(ctrl.getSnapshot().state.trail.at(-1)?.planSha256).toBe(expectedScopedHash);
    expect(ctrl.getSnapshot().telemetry.trailVerification.valid).toBe(true);

    // Replay denial on an already-applied card must NOT overwrite status or readbackSummary
    const originalReadback = updatedStepUp?.kind === 'step-up' ? updatedStepUp.readbackSummary : undefined;
    const replayDeny = await ctrl.denyStepUpCard(stepUp.id, 'late deny');
    expect(replayDeny).toBe(false);
    const afterReplayDeny = ctrl.getSnapshot().state.cards.find((c) => c.id === stepUp.id);
    expect(afterReplayDeny?.status).toBe('applied');
    expect(afterReplayDeny?.kind === 'step-up' && afterReplayDeny.readbackSummary).toBe(originalReadback);

    // requestCardRevision refuses already-resolved step-up cards and ask cards without false denials
    const trailLenBefore = ctrl.getSnapshot().state.trail.length;
    expect(await ctrl.requestCardRevision(stepUp.id, 'too late')).toBe(false);

    // Ask card with custom note records responseNote without auto-retriggering prompt classifier
    const ask = ctrl.getSnapshot().state.cards.find((c) => c.kind === 'ask' && c.status === 'pending');
    expect(ask?.kind).toBe('ask');
    if (ask && ask.kind === 'ask') {
      expect(await ctrl.requestCardRevision(ask.id, 'cannot revise ask via step-up path')).toBe(false);
      expect(ctrl.getSnapshot().state.trail.length).toBe(trailLenBefore);
      const answered = await ctrl.answerAsk(ask.id, ask.options[0]!.id, 'Include hardware key fallback');
      expect(answered).toBe(true);
      const savedAsk = ctrl.getSnapshot().state.cards.find((c) => c.id === ask.id);
      expect(savedAsk?.kind === 'ask' && savedAsk.responseNote).toBe('Include hardware key fallback');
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

    // Seeded captain lacks apply_tenant_description: MFA weakening reports honest Gate refusal, never "held"
    ctrl.sendDirectiveToSession(activeId, 'disable mfa for all users');
    await new Promise((r) => setTimeout(r, 680));
    const refusalMsg = ctrl.getSnapshot().activeSession!.messages.at(-1);
    expect(refusalMsg?.author).toBe('PingOne Gate');
    expect(refusalMsg?.text).toMatch(/Refused \(denied-out-of-scope\)/i);
    expect(ctrl.getSnapshot().state.trail.at(-1)?.summary).toMatch(/Gate refused MFA policy change/i);

    // dispose() clears running state and prevents stranded runs
    ctrl.sendDirectiveToSession(activeId, 'hello status check');
    expect(ctrl.getSnapshot().telemetry.activeRuns[activeId]).toBeDefined();
    ctrl.dispose();
    expect(ctrl.getSnapshot().telemetry.activeRuns[activeId]).toBeUndefined();
    expect(ctrl.getSnapshot().activeSession!.status).not.toBe('running');
  });

  it('re-checks tool revocation mid-turn, keeps compaction across prompts, and avoids Ask card ID collisions', async () => {
    const fixedNow = Date.parse('2026-12-10T17:05:00.000Z');
    const ctrl = createCockpitController({ nowMs: () => fixedNow });
    await ctrl.init();

    // Compaction baseline persists across a new prompt
    const freed = ctrl.compactContext();
    expect(freed).toBeGreaterThan(25_000);
    const activeId = ctrl.getSnapshot().activeSession!.id;
    ctrl.updateSessionModel(activeId, 'claude-haiku-5-5');
    const cachedAfterCompact = ctrl.getSnapshot().telemetry.contextSlices.find((s) => s.id === 'cached')!.tokens;
    ctrl.sendDirectiveToSession(activeId, 'quick hello');
    const cachedAfterPrompt = ctrl.getSnapshot().telemetry.contextSlices.find((s) => s.id === 'cached')!.tokens;
    expect(cachedAfterPrompt - cachedAfterCompact).toBeLessThan(5_000);

    // Two concurrent sessions running tenant-plan on the same fixed timestamp get unique Ask card IDs
    const sessions = ctrl.getSnapshot().state.sessions;
    const s1 = sessions[0]!;
    const s2 = sessions[1]!;
    ctrl.updateSessionModel(s1.id, 'claude-haiku-5-5');
    ctrl.updateSessionModel(s2.id, 'claude-haiku-5-5');
    ctrl.updateSessionThinking(s1.id, 'medium');
    ctrl.updateSessionThinking(s2.id, 'medium');
    ctrl.sendDirectiveToSession(s1.id, 'build retail bank tenant policy');
    ctrl.sendDirectiveToSession(s2.id, 'build retail bank tenant policy');
    await new Promise((r) => setTimeout(r, 480));
    const generatedAsks = ctrl.getSnapshot().state.cards.filter((c) => c.kind === 'ask' && c.id.startsWith('ask-plan-'));
    expect(generatedAsks).toHaveLength(2);
    expect(new Set(generatedAsks.map((c) => c.id)).size).toBe(2);

    // Revoking PingOne mid-turn refuses execution cleanly
    ctrl.sendDirectiveToSession(s1.id, 'build updated oidc policy');
    ctrl.toggleSessionTool(s1.id, 'pingone');
    await new Promise((r) => setTimeout(r, 480));
    const revokedMsg = ctrl.getSnapshot().state.sessions.find((s) => s.id === s1.id)!.messages.at(-1);
    expect(revokedMsg?.author).toBe('Tool Policy');
    expect(revokedMsg?.text).toMatch(/PingOne Gate tool was disabled/i);
    ctrl.dispose();
  });

  it('manages MCP connectors end-to-end across context, checks, turns, and onboarding', async () => {
    const ctrl = createCockpitController();
    await ctrl.init();

    const gh = createMcpServerFromPreset('github', { enabled: true })!;
    const added = ctrl.addMcpServer(gh);
    expect(added).toEqual({ added: true, activated: true });

    const vmAfterAdd = ctrl.getSnapshot();
    const schemaSlice = vmAfterAdd.telemetry.contextSlices.find((s) => s.id === 'mcp')!;
    expect(schemaSlice.detail).toContain('github');
    expect(vmAfterAdd.telemetry.sessionChecks.some((c) => c.name === 'github.mcp')).toBe(true);

    // Connector-aware turn executes against the enabled connector with honest [sim] logging
    const activeId = vmAfterAdd.activeSession!.id;
    ctrl.updateSessionModel(activeId, 'claude-haiku-5-5');
    ctrl.sendDirectiveToSession(activeId, 'check github pull requests');
    await new Promise((r) => setTimeout(r, 460));
    expect(ctrl.getSnapshot().activeSession!.messages.at(-1)?.text).toMatch(/Simulated github connector check/i);
    expect(ctrl.getSnapshot().state.trail.at(-1)?.summary).toMatch(/^\[sim\] /);

    // Tenant-plan prompts still take precedence over custom connector mentions
    ctrl.sendDirectiveToSession(activeId, 'update bank tenant policy and open github issue');
    await new Promise((r) => setTimeout(r, 640));
    expect(ctrl.getSnapshot().activeSession!.messages.at(-1)?.parsedAskCardIds?.length).toBeGreaterThan(0);

    // Core server policy protection: stock direct mcp-pingone cannot be relabeled gated or removed
    ctrl.setOrgMcpServerState('mcp-pingone', { gatedByPingOne: true });
    expect(
      ctrl.getSnapshot().state.orgConfig.importedSetup.mcpServers.find((m) => m.id === 'mcp-pingone')?.gatedByPingOne,
    ).toBe(false);
    expect(ctrl.removeMcpServer('mcp-pingone')).toBe(false);
    expect(ctrl.removeMcpServer('mcp-pong-gate')).toBe(false);

    // Turning connector off org-wide revokes it from ALL sessions (including inactive ones)
    const otherSessionId = ctrl.getSnapshot().state.sessions.find((s) => s.id !== activeId)!.id;
    ctrl.updateSessionHarnessMode(otherSessionId, 'captain');
    ctrl.toggleSessionMcpServer(otherSessionId, gh.id);
    expect(ctrl.getSnapshot().state.sessions.find((s) => s.id === otherSessionId)!.enabledMcpServers).toContain(gh.id);
    ctrl.setOrgMcpServerState(gh.id, { enabled: false, gatedByPingOne: false });
    expect(ctrl.getSnapshot().activeSession!.enabledMcpServers).not.toContain(gh.id);
    expect(ctrl.getSnapshot().state.sessions.find((s) => s.id === otherSessionId)!.enabledMcpServers).not.toContain(gh.id);
    ctrl.updateSessionHarnessMode(activeId, 'gate-enforced');
    expect(ctrl.setOrgMcpServerState(gh.id, { enabled: true }).blockedByGate).toBe(true);

    // Removing a custom connector cleans sessions cleanly
    expect(ctrl.removeMcpServer(gh.id)).toBe(true);
    expect(ctrl.getSnapshot().state.orgConfig.importedSetup.mcpServers.some((m) => m.id === gh.id)).toBe(false);

    // Onboarding applies identity, model, tools, preset connectors, invalidates stale pending step-up, and supports deselection
    const linear = createMcpServerFromPreset('linear', { enabled: true })!;
    ctrl.completeOnboarding({
      userDisplayName: 'Vedant',
      userEmail: 'vedant@pingidentity.com',
      pingOneHomeEnv: 'home-main',
      pingOneSandboxEnv: 'retail-sandbox',
      pingOneSsoEnabled: true,
      route: 'bedrock',
      bedrockRegion: 'us-west-2',
      bedrockRoleArn: 'arn:aws:iam::123456789012:role/pong-bedrock',
      defaultModel: 'claude-sonnet-5-5',
      starterTools: ['pingone', 'terminal'],
      addedMcpServers: [linear],
      defaultSlackChannel: '#ping-ops',
    });

    const afterOb = ctrl.getSnapshot();
    expect(afterOb.state.orgConfig.userDisplayName).toBe('Vedant');
    expect(afterOb.state.orgConfig.route).toBe('bedrock');
    expect(afterOb.activeSession!.model).toBe('claude-sonnet-5-5');
    expect(afterOb.activeSession!.environment).toBe('retail-sandbox');
    expect(afterOb.activeSession!.allowedTools).toContain('pingone');
    expect(afterOb.activeSession!.allowedTools).toContain('terminal');
    expect(afterOb.activeSession!.allowedTools).not.toContain('slack');
    expect(afterOb.activeSession!.allowedTools).toContain('read_brief');
    expect(afterOb.activeSession!.enabledMcpServers).toContain('mcp-linear');
    expect(afterOb.state.slackWorkspace.defaultChannels).toContain('#ping-ops');
    // Seeded step-up card bound to old owner/sandbox was invalidated when workspace changed
    const oldStepUp = afterOb.state.cards.find((c) => c.kind === 'step-up')!;
    expect(oldStepUp.status).toBe('expired');
    expect((await ctrl.approveStepUp(oldStepUp.id)).ok).toBe(false);

    // Re-running onboarding and deselecting Linear disables it org-wide and on sessions
    ctrl.completeOnboarding({
      userDisplayName: 'Vedant',
      userEmail: 'vedant@pingidentity.com',
      pingOneHomeEnv: 'home-main',
      pingOneSandboxEnv: 'retail-sandbox',
      pingOneSsoEnabled: true,
      route: 'bedrock',
      bedrockRegion: 'us-west-2',
      bedrockRoleArn: 'arn:aws:iam::123456789012:role/pong-bedrock',
      defaultModel: 'claude-sonnet-5-5',
      starterTools: ['pingone'],
      addedMcpServers: [],
      disabledPresetIds: ['mcp-linear'],
    });
    expect(ctrl.getSnapshot().state.orgConfig.importedSetup.mcpServers.find((m) => m.id === 'mcp-linear')?.enabled).toBe(false);
    expect(ctrl.getSnapshot().activeSession!.enabledMcpServers).not.toContain('mcp-linear');
    ctrl.dispose();
  });

  it('persists workspace settings across reloads sharing storage', async () => {
    const storeMap = new Map<string, string>();
    const storage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storeMap.set(k, v);
      },
    };
    const ctrl1 = createCockpitController({ storage });
    await ctrl1.init();
    ctrl1.completeOnboarding({
      userDisplayName: 'Maya',
      userEmail: 'maya@pingidentity.com',
      pingOneHomeEnv: 'home-eu',
      pingOneSandboxEnv: 'eu-demo',
      pingOneSsoEnabled: true,
      route: 'vertex',
      vertexProjectId: 'ping-eu',
      vertexRegion: 'europe-west4',
      defaultModel: 'claude-fable-5-2',
      starterTools: ['pingone', 'browser'],
      addedMcpServers: [createMcpServerFromPreset('github', { enabled: true })!],
      defaultSlackChannel: '#eu-ops',
    });
    ctrl1.dispose();

    const ctrl2 = createCockpitController({ storage });
    await ctrl2.init();
    const vm2 = ctrl2.getSnapshot();
    expect(vm2.state.orgConfig.userDisplayName).toBe('Maya');
    expect(vm2.state.orgConfig.route).toBe('vertex');
    expect(vm2.state.orgConfig.pingOneSandboxEnv).toBe('eu-demo');
    expect(vm2.state.orgConfig.importedSetup.mcpServers.some((m) => m.id === 'mcp-github' && m.enabled)).toBe(true);
    expect(vm2.state.slackWorkspace.defaultChannels).toContain('#eu-ops');
    ctrl2.dispose();
  });
});
