import { describe, expect, it } from 'vitest';
import { UNFILED, aggregate, folders, inFolder } from './aggregate';
import type { Action } from './actions';
import type { ForumEntry, Trust } from './forum';

let counter = 0;
function entry(action: Action, overrides: Partial<ForumEntry> & { at?: string } = {}): ForumEntry {
  const { at = '2026-11-01T00:00:00Z', ...rest } = overrides;
  return {
    key: `emails/${++counter}.eml`,
    trust: 'verified' as Trust,
    checks: [],
    identity: 'acme.example',
    sharedDomain: false,
    signedAt: new Date(at),
    hash: `hash-${counter}`,
    statement: { domain: 'acme.example', author: 'Ada', time: new Date(at), content: '' },
    action,
    ...rest
  };
}
const poll = (extra = {}) => entry({ kind: 'poll', poll: { poll: 'Q', options: ['Yes', 'No'], deadline: undefined, ...extra } });
const vote = (pollHash: string, choice: string, identity: string, at?: string, extra: Partial<ForumEntry> = {}) =>
  entry({ kind: 'vote', vote: { pollHash, poll: 'Q', vote: choice } }, { identity, at, ...extra });
const voters = (entries: ForumEntry[], now?: Date) =>
  Object.fromEntries(aggregate(entries, now).posts[0].tally!.options.map(o => [o.label, o.voters]));

describe('polls', () => {
  it('counts one vote per identity, latest wins', () => {
    const p = poll();
    expect(voters([
      p,
      vote(p.hash!, 'Yes', 'a.example', '2026-11-02T00:00:00Z'),
      vote(p.hash!, 'No', 'a.example', '2026-11-03T00:00:00Z'),
      vote(p.hash!, 'Yes', 'b.example', '2026-11-02T00:00:00Z')
    ])).toEqual({ Yes: ['b.example'], No: ['a.example'] });
  });

  it('keeps the last vote before the deadline', () => {
    const p = poll({ deadline: new Date('2026-11-05T00:00:00Z') });
    const late = vote(p.hash!, 'No', 'a.example', '2026-11-06T00:00:00Z');
    const entries = [p, vote(p.hash!, 'Yes', 'a.example', '2026-11-02T00:00:00Z'), late];
    const tally = aggregate(entries, new Date('2026-11-07T00:00:00Z')).posts[0].tally!;
    expect(tally.open).toBe(false);
    expect(tally.options[0].voters).toEqual(['a.example']);
    expect(tally.ignored).toEqual([{ entry: late, reason: 'Cast after the deadline' }]);
  });

  it('ignores votes that fail verification', () => {
    const p = poll();
    const forged = vote(p.hash!, 'Yes', 'a.example', undefined, { trust: 'dkim-failed' });
    const forum = aggregate([p, forged]);
    expect(forum.posts[0].tally!.options[0].voters).toEqual([]);
  });

  it('rejects unknown options unless free text is allowed', () => {
    const closed = poll();
    const free = poll({ allowArbitraryVote: true });
    expect(aggregate([closed, vote(closed.hash!, 'Maybe', 'a.example')]).posts[0].tally!.ignored).toHaveLength(1);
    expect(voters([free, vote(free.hash!, 'Maybe', 'a.example')]).Maybe).toEqual(['a.example']);
  });

  it('counts a replayed vote once', () => {
    const p = poll();
    const v = vote(p.hash!, 'Yes', 'a.example');
    expect(voters([p, v, { ...v, key: 'emails/replay.eml' }]).Yes).toEqual(['a.example']);
  });

  it('counts free text answers on a poll without options, grouping equal answers', () => {
    const p = poll({ options: [], allowArbitraryVote: true });
    expect(voters([
      p,
      vote(p.hash!, 'Better search', 'a.example'),
      vote(p.hash!, 'Better search', 'b.example'),
      vote(p.hash!, 'More languages', 'c.example')
    ])).toEqual({ 'Better search': ['a.example', 'b.example'], 'More languages': ['c.example'] });
  });

  it('keeps votes for unknown polls visible', () => {
    const forum = aggregate([vote('unknown', 'Yes', 'a.example')]);
    expect(forum.posts).toHaveLength(1);
  });
});

describe('threads', () => {
  it('nests replies and sorts by latest activity', () => {
    const older = entry({ kind: 'statement' }, { at: '2026-11-01T00:00:00Z' });
    const newer = entry({ kind: 'statement' }, { at: '2026-11-02T00:00:00Z' });
    const reply = entry({ kind: 'response', response: { hash: older.hash!, response: 'Hi' } }, { at: '2026-11-03T00:00:00Z' });
    const { posts } = aggregate([older, newer, reply]);
    expect(posts.map(post => post.entry)).toEqual([older, newer]);
    expect(posts[0].replies[0].entry).toBe(reply);
  });

  it('does not show types the forum does not use', () => {
    const post = entry({ kind: 'statement' });
    const dispute = entry({ kind: 'other', type: 'dispute_statement_content' });
    const rating = entry({ kind: 'other', type: 'rating' });
    const forum = aggregate([post, dispute, rating]);
    expect(forum.posts.map(p => p.entry)).toEqual([post]);
  });

  it('only lets the author supersede a statement', () => {
    const original = entry({ kind: 'statement' });
    const statementFields = { domain: 'x', author: 'x', time: new Date(), content: '', supersededStatement: original.hash };
    const stranger = entry({ kind: 'statement' }, { identity: 'evil.example', statement: statementFields });
    expect(aggregate([original, stranger]).posts.find(post => post.entry === original)!.supersededBy).toBeUndefined();
    const own = entry({ kind: 'statement' }, { statement: statementFields });
    expect(aggregate([original, own]).posts.find(post => post.entry === original)!.supersededBy).toBe(own.hash);
  });
});

describe('folders', () => {
  const tagged = (tags?: string[]) =>
    entry({ kind: 'statement' }, { statement: { domain: 'acme.example', author: 'Ada', time: new Date(), content: '', tags } });

  it('files conversations by the tags of their first post, replies follow', () => {
    const agenda = tagged(['Agenda']);
    const both = tagged(['Agenda', 'Paper']);
    const loose = tagged();
    const reply = entry({ kind: 'response', response: { hash: loose.hash!, response: 'Hi' } }, {
      statement: { domain: 'acme.example', author: 'Ada', time: new Date(), content: '', tags: ['Paper'] }
    });
    const { posts } = aggregate([agenda, both, loose, reply]);
    expect(folders(posts)).toEqual([{ tag: 'Agenda', count: 2 }, { tag: 'Paper', count: 1 }]);
    expect(posts.filter(inFolder('Paper')).map(post => post.entry)).toEqual([both]);
    expect(posts.filter(inFolder(UNFILED)).map(post => post.entry)).toEqual([loose]);
    expect(posts.filter(inFolder(null))).toHaveLength(3);
  });
});

describe('filter', () => {
  const counts = (entry: ForumEntry) => entry.identity === 'in.example';

  it('tallies only votes inside the filter and counts the rest', () => {
    const p = poll();
    const tally = aggregate([p, vote(p.hash!, 'Yes', 'in.example'), vote(p.hash!, 'No', 'out.example')], new Date(), counts).posts[0].tally!;
    expect(tally.options.map(option => option.voters)).toEqual([['in.example'], []]);
    expect(tally.outside).toBe(1);
  });

  it('keeps the latest vote from coming back when a filter excludes it', () => {
    const p = poll();
    const first = vote(p.hash!, 'Yes', 'a.example', '2026-11-02T00:00:00Z', { key: 'first' });
    const second = vote(p.hash!, 'No', 'a.example', '2026-11-03T00:00:00Z');
    const only = (entry: ForumEntry) => entry === p || entry === first;
    const tally = aggregate([p, first, second], new Date(), only).posts[0].tally!;
    expect(tally.options.map(option => option.voters)).toEqual([[], []]);
  });

  it('keeps an outside poll or parent as context, and drops outside posts otherwise', () => {
    const outsidePoll = poll();
    const parent = entry({ kind: 'statement' });
    const unrelated = entry({ kind: 'statement' });
    const reply = entry({ kind: 'response', response: { hash: parent.hash!, response: 'Hi' } }, { identity: 'in.example' });
    const { posts } = aggregate([outsidePoll, vote(outsidePoll.hash!, 'Yes', 'in.example'), parent, reply, unrelated], new Date(), counts);
    expect(posts.map(post => post.entry).sort((a, b) => a.key.localeCompare(b.key))).toEqual([outsidePoll, parent].sort((a, b) => a.key.localeCompare(b.key)));
    expect(posts.every(post => post.context)).toBe(true);
  });
});
