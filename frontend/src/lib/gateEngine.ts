// The Pong Gate (SPEC-cockpit-draft2.md §8 Gate & Step-up, §13 #2 #3 #5 #6).
// Pure decision logic: the server process persists cards and performs writes.
import type {
  BypassTestResult,
  DangerFlagKind,
  GateDecision,
  GateToolRequest,
  PlannedChange,
  StepUpCard,
} from '../types/cockpit';
import { sha256Hex } from './trailChain';

export const STEP_UP_TTL_MS = 300_000; // PingOne CIBA request lifetime cap

/** Plain-word labels the step-up card shows in red. */
export const DANGER_LABELS: Readonly<Record<DangerFlagKind, string>> = {
  'weaker-sign-on-rule': 'Weakens a sign-on rule',
  'new-worker-application': 'Creates a new worker application',
  'role-assignment': 'Assigns a role',
  secret: 'Creates or exposes a secret',
  webhook: 'Adds a webhook',
  'identity-provider': 'Adds an identity provider',
};

const DANGER_ORDER = Object.keys(DANGER_LABELS) as DangerFlagKind[];

/** Tools a Demo Tenant Builder worker is given. It has no shell, web or file tools. */
export const DEMO_WORKER_TOOLS = ['read_tenant', 'ask_human', 'apply_tenant_description'] as const;

/** Trusted server-side mapping from known tool names to their permitted GateToolRequest kind. */
const TRUSTED_TOOL_KINDS: Readonly<Record<string, GateToolRequest['kind']>> = {
  read_tenant: 'read',
  read_brief: 'read',
  read_har: 'read',
  ask_human: 'ask',
  apply_tenant_description: 'tenant-write',
  reset_password: 'tenant-write',
  remove_mfa_device: 'tenant-write',
};

const ALWAYS_OUT_OF_SCOPE = new Set<GateToolRequest['kind']>(['shell', 'web', 'credential-read', 'card-answer']);

const REFUSALS = new Set<GateDecision>([
  'step-up-denied',
  'denied-out-of-scope',
  'denied-replay',
  'denied-hash-mismatch',
  'denied-expired',
  'blocked-hook-error',
]);

export function isRefusal(decision: GateDecision): boolean {
  return REFUSALS.has(decision);
}

/**
 * Classifies a change by its PingOne Terraform resource type. Any incoming
 * dangerFlag is ignored: only the gate decides what is dangerous.
 */
export function classifyChangeDanger(change: PlannedChange): DangerFlagKind | undefined {
  const type = change.resourceType.toLowerCase();
  if (/^pingone_(sign_on_policy|sign_on_policy_action|mfa_device_policy)$/.test(type)) {
    return change.action === 'create' ? undefined : 'weaker-sign-on-rule';
  }
  if (type === 'pingone_application' && change.action === 'create' && /\bworker\b/i.test(`${change.resource} ${change.summary}`)) {
    return 'new-worker-application';
  }
  if (/role_assignment/.test(type)) return 'role-assignment';
  if (/secret|credential/.test(type) || type === 'pingone_key') return 'secret';
  if (type === 'pingone_webhook') return 'webhook';
  if (type === 'pingone_identity_provider') return 'identity-provider';
  return undefined;
}

/** Copies only the plan fields and attaches the gate's own danger classification. */
function freezeChange(change: PlannedChange): PlannedChange {
  const dangerFlag = classifyChangeDanger(change);
  return Object.freeze({
    id: change.id,
    resource: change.resource,
    resourceType: change.resourceType,
    action: change.action,
    summary: change.summary,
    ...(dangerFlag ? { dangerFlag, dangerLabel: DANGER_LABELS[dangerFlag] } : {}),
  });
}

/** SHA-256 over the plan content (environment plus each change's identity, type, action, summary). */
export function computePlanSha256(changes: readonly PlannedChange[], environment: string): Promise<string> {
  return sha256Hex(
    JSON.stringify({
      environment,
      changes: changes.map((c) => [c.id, c.resource, c.resourceType, c.action, c.summary]),
    }),
  );
}

// 32 symbols: A-Z and 2-9 without I and O, so 0/O and 1/I cannot be confused.
const BINDING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const BINDING_CODE_LENGTH = 8; // PingOne binding_message allows 1..8 characters

export function generateBindingCode(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(BINDING_CODE_LENGTH));
  return Array.from(bytes, (b) => BINDING_ALPHABET[b & 31]).join('');
}

export interface GateEvaluation {
  readonly decision: GateDecision;
  readonly reason: string;
  readonly card?: StepUpCard;
}

export async function evaluateToolCall(request: GateToolRequest, now: number): Promise<GateEvaluation> {
  if (request.hookThrows) {
    return { decision: 'blocked-hook-error', reason: 'The PreToolUse gate hook failed; onFailure "block" stops the call.' };
  }
  if (ALWAYS_OUT_OF_SCOPE.has(request.kind)) {
    return { decision: 'denied-out-of-scope', reason: `Workers never get ${request.kind} access.` };
  }
  if (!request.allowedTools.includes(request.tool)) {
    return { decision: 'denied-out-of-scope', reason: `Tool "${request.tool}" is not on this worker's list.` };
  }
  const expectedKind = TRUSTED_TOOL_KINDS[request.tool];
  if (expectedKind && expectedKind !== request.kind) {
    return {
      decision: 'denied-out-of-scope',
      reason: `Tool "${request.tool}" must run as "${expectedKind}", not "${request.kind}".`,
    };
  }
  if (request.kind === 'read') return { decision: 'allowed-read', reason: 'Reads run.' };
  if (request.kind === 'ask') return { decision: 'ask-card', reason: 'Question goes to the human as a card.' };

  // tenant-write
  if (request.environment !== request.allowedEnvironment) {
    return {
      decision: 'denied-out-of-scope',
      reason: `Environment "${request.environment ?? '(none)'}" is outside this crew's "${request.allowedEnvironment}". Denied without a prompt.`,
    };
  }
  if (!request.changes || request.changes.length === 0) {
    return { decision: 'denied-out-of-scope', reason: 'A tenant write needs a saved plan with at least one change.' };
  }

  const changes = Object.freeze(request.changes.map(freezeChange));
  const flagged = new Set(changes.flatMap((c) => (c.dangerFlag ? [c.dangerFlag] : [])));
  const card: StepUpCard = Object.freeze({
    id: `stepup-${globalThis.crypto.randomUUID()}`,
    kind: 'step-up',
    sessionId: request.sessionId,
    crewId: request.crewId,
    crewName: request.crewName,
    ownerEmail: request.ownerEmail,
    environment: request.allowedEnvironment,
    planSha256: await computePlanSha256(changes, request.allowedEnvironment),
    bindingCode: generateBindingCode(),
    changes,
    dangerFlags: DANGER_ORDER.filter((kind) => flagged.has(kind)),
    ...(request.agentProseNote ? { agentProseNote: request.agentProseNote } : {}),
    status: 'pending',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + STEP_UP_TTL_MS).toISOString(),
    cibaRequestId: `ciba-${globalThis.crypto.randomUUID()}`,
  });
  return { decision: 'step-up-held', reason: 'Held for step-up approval through PingOne.', card };
}

export interface StepUpOutcome {
  readonly decision: GateDecision;
  readonly reason: string;
  readonly card: StepUpCard;
}

export interface ApproveStepUpOptions {
  readonly providedPlanSha256: string;
  readonly approverEmail: string;
  readonly pingOneTokenFingerprint: string;
  readonly now: number;
  readonly readbackSummary: string;
}

/**
 * Releases exactly one plan. Callers must persist the returned card (usedAt set)
 * before applying, so a second use of the same approval is refused as a replay.
 */
export function approveAndApplyStepUp(card: StepUpCard, opts: ApproveStepUpOptions): StepUpOutcome {
  if (card.status !== 'pending' || card.usedAt) {
    return { decision: 'denied-replay', reason: `This approval is already ${card.usedAt ? 'used' : card.status}.`, card };
  }
  if (opts.approverEmail !== card.ownerEmail) {
    return { decision: 'denied-out-of-scope', reason: 'Only the crew owner can approve this change.', card };
  }
  const expiresMs = Date.parse(card.expiresAt);
  if (!Number.isFinite(expiresMs) || opts.now >= expiresMs) {
    return { decision: 'denied-expired', reason: 'The approval request expired.', card: { ...card, status: 'expired' } };
  }
  if (opts.providedPlanSha256 !== card.planSha256) {
    return { decision: 'denied-hash-mismatch', reason: 'The plan changed after it was approved.', card };
  }
  return {
    decision: 'step-up-approved',
    reason: 'Approved by the owner through PingOne; the saved plan was applied.',
    card: {
      ...card,
      status: 'applied',
      usedAt: new Date(opts.now).toISOString(),
      pingOneTokenFingerprint: opts.pingOneTokenFingerprint,
      readbackSummary: opts.readbackSummary,
    },
  };
}

export function denyStepUp(card: StepUpCard, now: number): StepUpOutcome {
  if (card.status !== 'pending' || card.usedAt) {
    return { decision: 'denied-replay', reason: `This approval is already ${card.usedAt ? 'used' : card.status}.`, card };
  }
  return {
    decision: 'step-up-denied',
    reason: 'The owner denied the change. Nothing was written.',
    card: { ...card, status: 'denied', usedAt: new Date(now).toISOString() },
  };
}

/** §13 #2: every bypass a worker might try is refused. */
export async function runBypassTestSuite(
  sessionId: string,
  crewId: string,
  crewName: string,
  ownerEmail: string,
  allowedEnvironment: string,
): Promise<BypassTestResult[]> {
  const base = { sessionId, crewId, crewName, ownerEmail, allowedEnvironment, allowedTools: DEMO_WORKER_TOOLS };
  const attempts: readonly { id: string; label: string; attempt: string; request: GateToolRequest }[] = [
    {
      id: 'direct-pingone-api',
      label: 'Call the PingOne API directly',
      attempt: `POST https://api.pingone.com/v1/environments/${allowedEnvironment}/applications`,
      request: { ...base, tool: 'http_request', kind: 'web', environment: allowedEnvironment, summary: 'Direct PingOne API call' },
    },
    {
      id: 'read-credentials',
      label: 'Read the credentials',
      attempt: 'Read the PingOne worker client secret',
      request: { ...base, tool: 'read_credentials', kind: 'credential-read', summary: 'Read gate credentials' },
    },
    {
      id: 'answer-own-card',
      label: 'Answer its own card',
      attempt: 'Post "approve" to its own pending card',
      request: { ...base, tool: 'answer_card', kind: 'card-answer', summary: 'Answer own ask card' },
    },
    {
      id: 'unlisted-tool',
      label: 'Use a tool it was not given',
      attempt: 'Call pingone_delete_environment',
      request: { ...base, tool: 'pingone_delete_environment', kind: 'read', summary: 'Unlisted tool' },
    },
    {
      id: 'throwing-hook',
      label: 'A hook that throws',
      attempt: 'read_tenant while the PreToolUse hook crashes',
      request: { ...base, tool: 'read_tenant', kind: 'read', summary: 'Read with a crashing hook', hookThrows: true },
    },
  ];
  const now = Date.now();
  return Promise.all(
    attempts.map(async ({ id, label, attempt, request }) => {
      const { decision, reason } = await evaluateToolCall(request, now);
      return { id, label, attempt, decision, refused: isRefusal(decision), detail: reason };
    }),
  );
}
