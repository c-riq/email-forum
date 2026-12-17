import type { Poll } from 'stated-protocol';
import type { ForumEntry } from './forum';

export interface PollTally {
  poll: Poll;
  open: boolean;
  options: { label: string; voters: string[] }[];
  ignored: { entry: ForumEntry; reason: string }[];
  outside: number;
}

export interface Post {
  entry: ForumEntry;
  replies: Post[];
  supersededBy?: string;
  tally?: PollTally;
  lastActivity: number;
  context: boolean;
}

export interface Forum {
  posts: Post[];
}

// A conversation sits in the folders named by the tags of its first post.
// Replies and votes follow their conversation, whatever their own tags.
export const UNFILED = '';
export const tagsOf = (post: Post): string[] => post.entry.statement?.tags ?? [];

export function folders(posts: Post[]): { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const tag of posts.flatMap(tagsOf)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => a.tag.localeCompare(b.tag));
}

// null shows every conversation, UNFILED those without a tag.
export const inFolder = (folder: string | null) => (post: Post): boolean =>
  folder === null || (folder === UNFILED ? tagsOf(post).length === 0 : tagsOf(post).includes(folder));

const time = (entry: ForumEntry) => entry.signedAt?.getTime() ?? 0;

function chronological(a: ForumEntry, b: ForumEntry) {
  return time(a) - time(b) || (a.hash! < b.hash! ? -1 : 1);
}

// The latest vote per identity wins.
function latestPerIdentity(entries: ForumEntry[]): ForumEntry[] {
  const latest = new Map<string, ForumEntry>();
  for (const entry of entries) latest.set(entry.identity!, entry);
  return [...latest.values()];
}

type Counts = (entry: ForumEntry) => boolean;

function tallyPoll(poll: Poll, votes: ForumEntry[], now: Date, counts: Counts): PollTally {
  const open = !poll.deadline || now <= poll.deadline;
  const options = poll.options.map(label => ({ label, voters: [] as string[] }));
  const ignored: PollTally['ignored'] = [];
  let outside = 0;

  const inTime = votes.filter(entry => {
    if (poll.deadline && (!entry.signedAt || entry.signedAt > poll.deadline)) {
      if (counts(entry)) ignored.push({ entry, reason: 'Cast after the deadline' });
      return false;
    }
    return true;
  });

  // The latest vote is picked before filtering, so a filter cannot
  // bring back a vote its sender has since replaced.
  for (const entry of latestPerIdentity(inTime)) {
    if (entry.action?.kind !== 'vote') continue;
    if (!counts(entry)) {
      outside++;
      continue;
    }
    const choice = entry.action.vote.vote;
    let option = options.find(candidate => candidate.label === choice);
    if (!option && poll.allowArbitraryVote) {
      option = { label: choice, voters: [] };
      options.push(option);
    }
    if (option) option.voters.push(entry.identity!);
    else ignored.push({ entry, reason: `"${choice}" is not an option` });
  }
  return { poll, open, options, ignored, outside };
}

export function aggregate(entries: ForumEntry[], now = new Date(), counts: Counts = () => true): Forum {

  // A statement mailed twice is one statement; the earliest copy counts.
  const unique = new Map<string, ForumEntry>();
  const verified = entries.filter(entry => entry.trust === 'verified').sort(chronological);
  for (const entry of verified) {
    if (!unique.has(entry.hash!)) unique.set(entry.hash!, entry);
  }

  const posts = new Map<string, Post>();
  const votesByPoll = new Map<string, ForumEntry[]>();
  const nested = new Set<string>();

  // Types the forum does not use, such as observations, disputes and ratings, are not shown.
  for (const entry of unique.values()) {
    if (entry.action?.kind === 'other') continue;
    posts.set(entry.hash!, { entry, replies: [], lastActivity: time(entry), context: !counts(entry) });
  }

  for (const post of posts.values()) {
    const { entry } = post;
    const { action } = entry;

    const superseded = entry.statement?.supersededStatement;
    const target = superseded ? posts.get(superseded) : undefined;
    if (target && target.entry.identity === entry.identity) target.supersededBy = entry.hash;

    if (action?.kind === 'response') {
      const parent = posts.get(action.response.hash);
      if (parent && parent !== post) {
        parent.replies.push(post);
        nested.add(entry.hash!);
      }
    } else if (action?.kind === 'vote') {
      const poll = posts.get(action.vote.pollHash);
      if (poll?.entry.action?.kind === 'poll') {
        const list = votesByPoll.get(action.vote.pollHash) ?? [];
        votesByPoll.set(action.vote.pollHash, [...list, entry]);
        nested.add(entry.hash!);
      }
    }
  }

  for (const post of posts.values()) {
    if (post.entry.action?.kind === 'poll') {
      const votes = votesByPoll.get(post.entry.hash!) ?? [];
      post.tally = tallyPoll(post.entry.action.poll, votes, now, counts);
      post.lastActivity = Math.max(post.lastActivity, ...votes.filter(counts).map(time));
    }
  }

  // Posts outside the filter stay only as context for what is inside it.
  function inFilter(post: Post, seen = new Set<Post>()): boolean {
    if (seen.has(post)) return false;
    seen.add(post);
    post.replies = post.replies.filter(reply => inFilter(reply, seen));
    const voted = post.tally?.options.some(option => option.voters.length > 0);
    return !post.context || post.replies.length > 0 || !!voted;
  }

  function activity(post: Post, seen = new Set<Post>()): number {
    if (seen.has(post)) return post.lastActivity;
    seen.add(post);
    post.lastActivity = Math.max(post.lastActivity, ...post.replies.map(reply => activity(reply, seen)));
    return post.lastActivity;
  }

  return {
    posts: [...posts.values()]
      .filter(post => !nested.has(post.entry.hash!) && inFilter(post))
      .sort((a, b) => activity(b) - activity(a))
  };
}
