// Parses `<!-- yoji:ask { ... } -->` card markers out of agent messages
// (SPEC-cockpit-draft2.md §5, §9). Marker format follows yoji's docs/cards.md
// (Apache-2.0); this parser is Pong's own and drops two yoji behaviours:
// typed replies never answer a card, and cards carry no remote images.
import type { AskCard, AskCardOption } from '../types/cockpit';

export interface AskParseContext {
  readonly messageId: string;
  readonly sessionId: string;
  readonly crewId: string;
  readonly crewName: string;
  readonly createdAt: string;
}

export interface AskParseResult {
  readonly cleanText: string;
  readonly cards: readonly AskCard[];
}

export type AskAnswerResult =
  | { readonly ok: true; readonly card: AskCard }
  | { readonly ok: false; readonly reason: 'not-pending' | 'unknown-option' };

const MARKER = /<!--\s*yoji:ask\s*([\s\S]*?)-->/g;

const IMAGE_PATTERNS: readonly RegExp[] = [
  /<img\b[^>]*>?/gi, // HTML image tags, closed or not
  /!\[[^\]]*\]\([^)]*\)/g, // markdown images
  /data:image\/[^\s"')]*/gi,
  /https?:\/\/[^\s"')]*/gi,
];

/** Removes remote image references and URLs from a card field. */
export function stripRemoteContent(value: string): string {
  let out = value;
  for (const pattern of IMAGE_PATTERNS) out = out.replace(pattern, '');
  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const textField = (v: unknown): string | undefined =>
  typeof v === 'string' ? stripRemoteContent(v) || undefined : undefined;

const safeId = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const id = v.trim().replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64);
  return id && /[A-Za-z0-9]/.test(id) ? id : undefined;
};

function parseOptions(raw: unknown): AskCardOption[] {
  if (!Array.isArray(raw)) return [];
  const options: AskCardOption[] = [];
  const seen = new Set<string>();
  raw.forEach((item, index) => {
    if (!isRecord(item)) return;
    const label = textField(item.label);
    const id = safeId(item.id) ?? `option-${index + 1}`;
    if (!label || seen.has(id)) return;
    seen.add(id);
    const description = textField(item.description);
    options.push({
      id,
      label,
      ...(description ? { description } : {}),
      ...(item.destructive === true ? { destructive: true } : {}),
    });
  });
  return options;
}

function toCard(json: string, index: number, ctx: AskParseContext): AskCard | undefined {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!isRecord(data)) return undefined;
  const options = parseOptions(data.options);
  const prompt = textField(data.prompt) ?? textField(data.question);
  if (options.length === 0 || !prompt) return undefined;
  return {
    id: safeId(data.id) ?? `${ctx.messageId}-ask-${index + 1}`,
    kind: 'ask',
    sessionId: ctx.sessionId,
    crewId: ctx.crewId,
    crewName: ctx.crewName,
    title: textField(data.title) ?? 'Needs your decision',
    prompt,
    options,
    status: 'pending',
    createdAt: ctx.createdAt,
  };
}

/**
 * Returns the message text with valid markers removed, plus one card per valid
 * marker. Malformed markers stay in the text so the human can see them.
 */
export function parseAskMarkers(text: string, ctx: AskParseContext): AskParseResult {
  const cards: AskCard[] = [];
  const cleanText = text
    .replace(MARKER, (whole, json: string) => {
      const card = toCard(json, cards.length, ctx);
      if (!card || cards.some((c) => c.id === card.id)) return whole;
      cards.push(card);
      return '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { cleanText, cards };
}

/** The only way to answer a card: a click carrying an option id the card offers. */
export function answerAskCard(card: AskCard, optionId: string, answeredAt: string): AskAnswerResult {
  if (card.status !== 'pending' || card.selectedOptionId !== undefined) return { ok: false, reason: 'not-pending' };
  if (!card.options.some((o) => o.id === optionId)) return { ok: false, reason: 'unknown-option' };
  return { ok: true, card: { ...card, status: 'answered', selectedOptionId: optionId, answeredAt } };
}

/** A typed reply such as "approve all" never answers a card. */
export function canTypedTextAnswerCard(): false {
  return false;
}
