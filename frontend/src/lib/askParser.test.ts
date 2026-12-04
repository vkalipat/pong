import { describe, expect, it } from 'vitest';
import { answerAskCard, canTypedTextAnswerCard, parseAskMarkers, stripRemoteContent } from './askParser';

const ctx = {
  messageId: 'msg-1',
  sessionId: 'session-1',
  crewId: 'crew-1',
  crewName: 'Demo Tenant Builder',
  createdAt: '2026-12-10T17:00:00.000Z',
};

const marker = (obj: unknown) => `<!-- yoji:ask ${JSON.stringify(obj)} -->`;

const planAsk = {
  id: 'plan',
  title: 'Build plan',
  prompt: 'Build the bank tenant with these four steps?',
  options: [
    { id: 'approve', label: 'Approve plan' },
    { id: 'revise', label: 'Revise', description: 'Send it back' },
    { id: 'cancel', label: 'Cancel', destructive: true },
  ],
};

describe('parseAskMarkers', () => {
  it('extracts a typed card and removes the marker from the text', () => {
    const { cleanText, cards } = parseAskMarkers(`Here is the plan.\n\n${marker(planAsk)}\n\nWaiting on you.`, ctx);
    expect(cleanText).toBe('Here is the plan.\n\nWaiting on you.');
    expect(cards).toEqual([
      {
        id: 'plan',
        kind: 'ask',
        sessionId: 'session-1',
        crewId: 'crew-1',
        crewName: 'Demo Tenant Builder',
        title: 'Build plan',
        prompt: 'Build the bank tenant with these four steps?',
        options: [
          { id: 'approve', label: 'Approve plan' },
          { id: 'revise', label: 'Revise', description: 'Send it back' },
          { id: 'cancel', label: 'Cancel', destructive: true },
        ],
        status: 'pending',
        createdAt: '2026-12-10T17:00:00.000Z',
      },
    ]);
  });

  it('parses several markers and derives ids and defaults when absent', () => {
    const text = `${marker({ question: 'A?', options: [{ label: 'Yes' }, { label: 'No' }] })} and ${marker({ prompt: 'B?', options: [{ id: 'ok', label: 'OK' }] })}`;
    const { cleanText, cards } = parseAskMarkers(text, ctx);
    expect(cleanText).toBe('and');
    expect(cards.map((c) => c.id)).toEqual(['msg-1-ask-1', 'msg-1-ask-2']);
    expect(cards[0]?.title).toBe('Needs your decision');
    expect(cards[0]?.options.map((o) => o.id)).toEqual(['option-1', 'option-2']);
  });

  it('ignores malformed JSON, missing options and missing prompts without throwing', () => {
    const bad = [
      '<!-- yoji:ask {not json} -->',
      marker({ prompt: 'No options' }),
      marker({ prompt: 'Empty options', options: [] }),
      marker({ prompt: 'Bad options', options: 'approve' }),
      marker({ options: [{ label: 'x' }] }),
      marker(['array']),
      '<!-- yoji:ask -->',
    ];
    for (const text of bad) {
      const result = parseAskMarkers(`before ${text} after`, ctx);
      expect(result.cards).toEqual([]);
      expect(result.cleanText).toContain('before');
    }
  });

  it('strips remote images and URLs from every card field and drops unknown fields', () => {
    const { cards } = parseAskMarkers(
      marker({
        title: 'Plan <img src="https://evil.example/t.gif">',
        prompt: 'See ![x](https://evil.example/p.png) and data:image/png;base64,AAAA now http://evil.example/beacon',
        image: 'https://evil.example/i.png',
        options: [
          { id: 'a', label: 'Go <img src=x onerror=alert(1)>', description: 'https://evil.example/d' },
          { id: 'b', label: 'https://evil.example/only-a-url' },
        ],
      }),
      ctx,
    );
    const card = cards[0]!;
    const serialized = JSON.stringify(card);
    for (const banned of ['http://', 'https://', 'data:image/', '<img', 'evil.example']) {
      expect(serialized).not.toContain(banned);
    }
    expect(card.title).toBe('Plan');
    expect(card.prompt).toBe('See and now');
    expect(card.options).toEqual([{ id: 'a', label: 'Go' }]);
    expect('image' in card).toBe(false);
  });

  it('sanitizes ids and drops duplicate option ids', () => {
    const { cards } = parseAskMarkers(
      marker({ id: 'x"><script>', prompt: 'p', options: [{ id: 'a', label: '1' }, { id: 'a', label: '2' }] }),
      ctx,
    );
    expect(cards[0]?.id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(cards[0]?.options).toEqual([{ id: 'a', label: '1' }]);
  });

  it('stripRemoteContent leaves plain text alone', () => {
    expect(stripRemoteContent('Send the reply to the customer?')).toBe('Send the reply to the customer?');
  });
});

describe('answering cards', () => {
  const card = parseAskMarkers(marker(planAsk), ctx).cards[0]!;

  it('accepts a click on an existing option of a pending card', () => {
    const result = answerAskCard(card, 'approve', '2026-12-10T17:01:00.000Z');
    expect(result).toEqual({
      ok: true,
      card: { ...card, status: 'answered', selectedOptionId: 'approve', answeredAt: '2026-12-10T17:01:00.000Z' },
    });
    expect(card.status).toBe('pending');
  });

  it('refuses unknown options and typed text posing as an option', () => {
    expect(answerAskCard(card, 'approve all', 't')).toEqual({ ok: false, reason: 'unknown-option' });
    expect(answerAskCard(card, 'Approve plan', 't')).toEqual({ ok: false, reason: 'unknown-option' });
  });

  it('refuses a second answer', () => {
    const first = answerAskCard(card, 'approve', 't1');
    if (!first.ok) throw new Error('expected first answer to succeed');
    expect(answerAskCard(first.card, 'cancel', 't2')).toEqual({ ok: false, reason: 'not-pending' });
  });

  it('never lets typed text answer a card', () => {
    expect(canTypedTextAnswerCard()).toBe(false);
  });
});
