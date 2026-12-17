import { extractStatement } from '@email-forum/mail';
import { buildDisputeContentContent, buildObservationContent, buildRating, buildResponseContent, buildStatement, parseStatement } from 'stated-protocol';
import { describe, expect, it } from 'vitest';
import { buildEmailBody, parseAction } from './actions';
import type { ActionKind, ComposerFields } from './actions';

const organisation = { name: 'Acme', domain: 'acme.example' };
const sender = { name: 'Ada Lovelace', organisation };
const time = new Date('2026-11-01T10:00:00Z');
const hash = 'qg51IiW3RKIXSxiaF_hVQdZdtHzKsU4YePxFuZ2YVtQ';
// As the forum reads a sent mail, which also undoes the protected indentation.
const read = (kind: ActionKind, fields: ComposerFields) => extractStatement(buildEmailBody(sender, kind, fields, time))!;
const parse = (kind: ActionKind, fields: ComposerFields) => parseAction(parseStatement({ statement: read(kind, fields) }));

describe('email body generation', () => {
  it('builds a message', () => {
    const statement = parseStatement({ statement: read('statement', { message: 'First line\n\n\nSecond line' }) });
    expect(statement).toMatchObject({ domain: 'acme.example', author: 'Acme', representative: 'Ada Lovelace', content: 'First line\nSecond line' });
  });

  it('publishes for the organisation, signed by the person', () => {
    const body = buildEmailBody({ name: 'Ada', organisation }, 'statement', { message: 'Hi' }, time);
    expect(parseStatement({ statement: extractStatement(body)! })).toMatchObject({ domain: 'acme.example', author: 'Acme', representative: 'Ada' });
  });

  it('builds a poll', () => {
    const action = parse('poll', { poll: 'Merge?', option1: 'Yes', option3: 'No', deadline: '2026-12-01T10:00', scope: 'Members' });
    expect(action).toMatchObject({ kind: 'poll', poll: { poll: 'Merge?', options: ['Yes', 'No'], scopeDescription: 'Members' } });
  });

  it('builds a vote', () => {
    expect(parse('vote', { pollHash: hash, poll: 'Merge?', vote: 'Yes' }))
      .toEqual({ kind: 'vote', vote: { pollHash: hash, poll: 'Merge?', vote: 'Yes' } });
  });

  it('keeps a multi-line reply on one line', () => {
    expect(parse('response', { hash, response: 'One\ntwo' }))
      .toEqual({ kind: 'response', response: { hash, response: 'One two' } });
  });

  it('reads types the forum does not use as other', () => {
    const typed = (content: string) => parseAction(parseStatement({ statement: buildStatement({ domain: 'acme.example', author: 'Ada', time, content }) }));
    expect(typed(buildDisputeContentContent({ hash }))).toEqual({ kind: 'other', type: 'dispute_statement_content' });
    expect(typed(buildRating({ subjectName: 'Treaty', rating: 4 }))).toEqual({ kind: 'other', type: 'rating' });
    expect(typed(buildObservationContent({ subject: 'Org', property: 'Size', value: '10' }))).toEqual({ kind: 'other', type: 'observation' });
  });

  it('files a message in folders', () => {
    const statement = parseStatement({ statement: read('statement', { message: 'Hi', tags: 'Agenda, Working paper,, Agenda ' }) });
    expect(statement.tags).toEqual(['Agenda', 'Working paper']);
    expect(parseStatement({ statement: read('statement', { message: 'Hi' }) }).tags).toBeUndefined();
  });

  describe('indentation', () => {
    const hash = 'qg51IiW3RKIXSxiaF_hVQdZdtHzKsU4YePxFuZ2YVtQ';
    const reply = { hash, response: 'test mobile' };
    const body = buildEmailBody(sender, 'response', reply, time);
    const canonical = buildStatement({
      domain: 'acme.example', author: 'Acme', representative: sender.name, time,
      content: buildResponseContent(reply)
    });

    it('uses no-break spaces for all leading whitespace', () => {
      expect(body).not.toMatch(/^ /m);
      expect(body).toContain('\u00a0'.repeat(8) + 'test mobile');
    });

    it('does not alter text after the indentation', () => {
      expect(body).toContain('Stated protocol version: 5.3\nPublishing domain: acme.example');
      expect(body).toContain('\u00a0\u00a0\u00a0\u00a0Type: Response');
    });

    it('reads back as the canonical statement, so the hash is stable', () => {
      expect(extractStatement(body)).toBe(canonical);
    });

    it('survives leading spaces being collapsed', () => {
      expect(extractStatement(body.replace(/^[ \t]+/gm, ''))).toBe(canonical);
    });
  });

  it('asks for missing input', () => {
    expect(() => buildEmailBody({ name: 'A' }, 'statement', { message: 'x' }, time)).toThrow('Choose your organisation');
    expect(() => buildEmailBody({ ...sender, name: '' }, 'statement', { message: 'x' }, time)).toThrow('Your name is required');
    expect(() => buildEmailBody(sender, 'statement', {}, time)).toThrow('Message is required');
    expect(() => buildEmailBody(sender, 'response', { response: 'x' }, time)).toThrow('Referenced statement is required');
  });
});
