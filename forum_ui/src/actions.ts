import {
  buildPollContent,
  buildResponseContent,
  buildStatement,
  buildVoteContent,
  parsePoll,
  parseResponseContent,
  parseStatement,
  parseVote,
  sha256
} from 'stated-protocol';
import type { Poll, ResponseContent, Statement, Vote } from 'stated-protocol';

// Only the action formats of the Stated protocol are used. Identity comes from
// DKIM, so statement signatures and verification statements carry no weight.
// The forum uses only the types below. Any other type, such as observations,
// disputes or ratings, is parsed as 'other' and not shown.
export type Action =
  | { kind: 'statement' }
  | { kind: 'poll'; poll: Poll }
  | { kind: 'vote'; vote: Vote }
  | { kind: 'response'; response: ResponseContent }
  | { kind: 'other'; type: string };

export type ActionKind = Exclude<Action['kind'], 'other'>;

export function parseAction(statement: Statement & { type?: string; formatVersion: string }): Action {
  const { content, formatVersion, type } = statement;
  switch (type) {
    case undefined:
      return { kind: 'statement' };
    case 'poll':
      return { kind: 'poll', poll: parsePoll(content, formatVersion) };
    case 'vote':
      return { kind: 'vote', vote: parseVote(content) };
    case 'response':
      return { kind: 'response', response: parseResponseContent(content) };
    default:
      return { kind: 'other', type };
  }
}

// References use the hash of the full text, which is unambiguous even if a
// message contains a "---" line.
export const statementHash = (text: string): string => sha256(text);

export type ComposerFields = Record<string, string>;

const singleLine = (value: string | undefined) => (value || '').replace(/\s*\n\s*/g, ' ').trim();
const required = (value: string | undefined, label: string) => {
  const line = singleLine(value);
  if (!line) throw new Error(`${label} is required`);
  return line;
};

// Tags sort conversations into folders. The protocol joins them with ", ",
// so a tag cannot contain a comma.
export const parseTags = (value: string | undefined): string[] =>
  [...new Set((value ?? '').split(',').map(singleLine).filter(Boolean))];

function buildContent(kind: ActionKind, fields: ComposerFields): string {
  switch (kind) {
    case 'statement':
      return required(fields.message, 'Message') && fields.message.trim().replace(/\n\s*\n+/g, '\n');
    case 'poll':
      return buildPollContent({
        poll: required(fields.poll, 'Question'),
        options: [1, 2, 3, 4, 5].map(i => singleLine(fields[`option${i}`])).filter(Boolean),
        deadline: fields.deadline ? new Date(fields.deadline) : undefined,
        scopeDescription: singleLine(fields.scope) || undefined,
        allowArbitraryVote: fields.allowFreeText === 'true' ? true : undefined
      });
    case 'vote':
      return buildVoteContent({
        pollHash: required(fields.pollHash, 'Poll id'),
        poll: required(fields.poll, 'Poll question'),
        vote: required(fields.vote, 'Vote')
      });
    case 'response':
      return buildResponseContent({
        hash: required(fields.hash, 'Referenced statement'),
        response: required(fields.response, 'Reply')
      });
  }
}

// Gmail mobile collapses ordinary leading spaces when it builds the text/plain
// part, but keeps no-break spaces. The forum reads them back as ordinary spaces,
// so the statement hash does not change.
export const protectIndentation = (statement: string): string =>
  statement.replace(/^ +/gm, spaces => '\u00a0'.repeat(spaces.length));

// The organisation is the Author and the person its signing representative.
// Which address sends is up to the sender; DKIM shows it in the sent email.
export interface Sender {
  name: string;
  organisation?: { name: string; domain: string };
}

// Parsing the result back guarantees the forum will accept what was generated.
// Attachments are listed by name, <hash>.pdf; the files go into the email itself.
export function buildEmailBody(
  sender: Sender, kind: ActionKind, fields: ComposerFields, time: Date, attachments: string[] = []
): string {
  if (!sender.organisation) throw new Error('Choose your organisation');
  const statement = buildStatement({
    domain: sender.organisation.domain,
    author: sender.organisation.name,
    representative: required(sender.name, 'Your name'),
    time,
    tags: parseTags(fields.tags),
    content: buildContent(kind, fields),
    attachments: attachments.length > 0 ? attachments : undefined
  });
  parseAction(parseStatement({ statement }));
  return protectIndentation(statement);
}
