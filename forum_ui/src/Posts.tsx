import type { DkimCheck } from '@email-forum/mail';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { tagsOf } from './aggregate';
import type { PollTally, Post } from './aggregate';
import { isPdfName } from './attachments';
import type { Draft } from './Composer';
import { BUCKET_URL, DOH_URLS } from './config';
import type { ForumEntry } from './forum';
import { PdfViewer } from './PdfViewer';
import { isRepresentative } from './registry';

type Compose = (draft: Draft) => void;

const KIND_LABELS: Record<string, string> = {
  poll: 'Poll',
  vote: 'Vote',
  response: 'Reply'
};

const formatTime = (date?: Date) =>
  date?.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) ?? 'Unknown time';

function Byline({ entry }: { entry: ForumEntry }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="byline">
      <div className="byline-row">
        <strong>{entry.statement?.author}</strong>
        <button className="badge" onClick={() => setOpen(!open)} aria-expanded={open}>
          ✓ {entry.identity}
        </button>
        {entry.statement?.representative && <span className="muted">signed by {entry.statement.representative}</span>}
        {entry.representing && isRepresentative(entry.from) && <span className="muted">registered representative, from {entry.from}</span>}
        <span className="muted">{formatTime(entry.signedAt)}</span>
      </div>
      {open && <Proof entry={entry} />}
    </div>
  );
}

function Check({ ok, children }: { ok?: boolean; children: ReactNode }) {
  if (ok === undefined) return null;
  return <p className={ok ? 'result good' : 'result bad'}>{ok ? '✓' : '✗'} {children}</p>;
}

function SignatureProof({ check }: { check: DkimCheck }) {
  const bodyMatches = check.bodyHash === undefined ? undefined : check.bodyHash === check.signedBodyHash;
  const keyUrl = `${DOH_URLS[0]}?name=${encodeURIComponent(check.keyName ?? '')}&type=TXT`;
  return (
    <div className="signature">
      <h3>Signature by {check.domain} <span className="muted">{check.algorithm}, selector {check.selector}</span></h3>

      {check.bodyHash && <>
        <h4>Email body hash</h4>
        <code className="value">{check.bodyHash}</code>
        {!bodyMatches && <>
          <h4>Body hash in the signature</h4>
          <code className="value">{check.signedBodyHash}</code>
        </>}
        <Check ok={bodyMatches}>
          {bodyMatches ? 'Matches the body hash in the signature' : 'Differs from the body hash in the signature'}
        </Check>
      </>}

      {check.signedDataHash && <>
        <h4>Signed headers hash</h4>
        <code className="value">{check.signedDataHash}</code>
        <p className="muted">Covers {check.signedHeaders.join(', ')} and the body hash.</p>
      </>}

      {check.keyName && <>
        <h4>Public key from DNS{check.keyBits && <span className="muted"> ({check.keyBits} bit)</span>}</h4>
        <p className="muted"><a href={keyUrl}>{check.keyName}</a></p>
        {check.publicKey
          ? <code className="value">{check.publicKey}</code>
          : <p className="muted">Not retrieved</p>}
      </>}

      {check.signature && <>
        <h4>Signature</h4>
        <code className="value">{check.signature}</code>
      </>}

      <Check ok={check.signatureValid}>
        {check.signatureValid
          ? 'Signature matches: the public key verifies it against the signed headers hash'
          : 'Signature does not match the signed headers hash'}
      </Check>
      {check.detail && check.signatureValid !== false && <p className="result bad">✗ {check.detail}</p>}
    </div>
  );
}

// Makes whitespace visible, since the extraction rules turn on it. No-break
// spaces never reach a statement: extraction turns them into spaces.
const MARKS: Record<string, string> = { ' ': '·', '\t': '→' };

function Visible({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  return (
    <pre className="visible">
      {lines.map((line, index) => (
        <span key={index}>
          {line.split(/([ \t])/).map((piece, at) =>
            MARKS[piece] ? <span className="ws" key={at}>{MARKS[piece]}</span> : piece)}
          {index < lines.length - 1 && <span className="ws">↵{'\n'}</span>}
        </span>
      ))}
    </pre>
  );
}

function StatementProof({ entry }: { entry: ForumEntry }) {
  return (
    <div className="signature">
      <h3>Statement</h3>
      <p className="muted">
        The statement is read from the email's first plain-text part by fixed rules, listed on the Authentication
        page. Whitespace is shown as · space, → tab and ↵ line break.
      </p>
      {entry.text !== undefined ? <Visible text={entry.text} /> : <p className="muted">No statement at the start of the text</p>}
      {entry.hash && <>
        <h4>Statement hash</h4>
        <code className="value">{entry.hash}</code>
        <p className="muted">SHA-256 of the extracted statement's UTF-8 bytes, in URL-safe base64. Replies and votes refer to it.</p>
      </>}
      {entry.statement?.attachments && <>
        <h4>Attachments listed in the statement</h4>
        {entry.statement.attachments.map(name => <code className="value" key={name}>{name}</code>)}
        <p className="muted">SHA-256 of each file, in URL-safe base64. A download is checked against it.</p>
      </>}
    </div>
  );
}

function Proof({ entry }: { entry: ForumEntry }) {
  return (
    <div className="proof">
      <dl>
        {entry.from && <><dt>From</dt><dd>{entry.from}</dd></>}
        {entry.representing && <><dt>Representative</dt><dd>{entry.from} is a registered representative of {entry.representing}.</dd></>}
        {entry.sharedDomain && <><dt>Note</dt><dd>Shared mail domain: this proves the mailbox, not an organisation.</dd></>}
        <dt>Source</dt><dd><a href={`${BUCKET_URL}/${entry.key}`}>Raw email</a></dd>
      </dl>
      {entry.checks.map((check, index) => <SignatureProof key={index} check={check} />)}
      <StatementProof entry={entry} />
    </div>
  );
}

// A poll that allows free text takes any answer. Answers already given show as
// options, so others can vote for them too.
function FreeTextVote({ onVote }: { onVote: (choice: string) => void }) {
  const [answer, setAnswer] = useState('');
  const choice = answer.replace(/\s+/g, ' ').trim();
  return (
    <form className="free-vote" onSubmit={event => { event.preventDefault(); if (choice) onVote(choice); }}>
      <input value={answer} onChange={event => setAnswer(event.target.value)} placeholder="Your own answer"
        aria-label="Your own answer" maxLength={200} />
      <button type="submit" disabled={!choice}>Vote</button>
    </form>
  );
}

function PollResults({ tally, entry, onCompose }: { tally: PollTally; entry: ForumEntry; onCompose: Compose }) {
  const total = tally.options.reduce((sum, option) => sum + option.voters.length, 0);
  const { poll } = tally;
  const vote = (choice: string) => onCompose({
    kind: 'vote',
    fields: { pollHash: entry.hash!, poll: poll.poll, vote: choice },
    context: { author: authorOf(entry), text: poll.poll }
  });

  return (
    <div className="poll">
      <h2>{poll.poll}</h2>
      <p className="muted">
        {total} {total === 1 ? 'vote' : 'votes'}
        {poll.deadline && ` · ${tally.open ? 'closes' : 'closed'} ${formatTime(poll.deadline)}`}
        {poll.scopeDescription && ` · Who can vote: ${poll.scopeDescription}`}
        {poll.allowArbitraryVote && ' · Free text answers allowed'}
        {tally.outside > 0 && ` · ${tally.outside} more outside this filter`}
      </p>
      {tally.options.map(option => {
        const share = total ? option.voters.length / total : 0;
        return (
          <div className="option" key={option.label}>
            <div className="option-row">
              <span>{option.label}</span>
              <span className="count">{option.voters.length}</span>
              {tally.open && <button onClick={() => vote(option.label)}>Vote</button>}
            </div>
            <div className="bar"><div style={{ width: `${share * 100}%` }} /></div>
            {option.voters.length > 0 && <p className="muted voters">{option.voters.join(', ')}</p>}
          </div>
        );
      })}
      {tally.open && poll.allowArbitraryVote && <FreeTextVote onVote={vote} />}
      {tally.ignored.length > 0 && (
        <details>
          <summary>{tally.ignored.length} ignored</summary>
          <ul>{tally.ignored.map(({ entry, reason }) => <li key={entry.key}>{entry.identity}: {reason}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

function AttachmentLink({ name, index }: { name: string; index: number }) {
  const [open, setOpen] = useState(false);
  if (!isPdfName(name)) return <li className="muted">Attachment {index + 1} is not a PDF and is not shown</li>;
  const title = `PDF ${index + 1}`;
  return (
    <li>
      <button type="button" className="file" onClick={() => setOpen(true)} title={name}>
        📄 {title} <span className="muted">{name.slice(0, 8)}…</span>
      </button>
      {open && <PdfViewer name={name} title={title} onClose={() => setOpen(false)} />}
    </li>
  );
}

function Attachments({ entry }: { entry: ForumEntry }) {
  const names = entry.statement?.attachments;
  if (!names) return null;
  return <ul className="attachments">{names.map((name, index) => <AttachmentLink key={name} name={name} index={index} />)}</ul>;
}

const authorOf = (entry: ForumEntry) => entry.statement?.author ?? entry.identity ?? 'Unknown sender';

// What a reply quotes from the post it answers.
function excerpt(entry: ForumEntry): string {
  const action = entry.action;
  switch (action?.kind) {
    case 'vote': return `Voted ${action.vote.vote} on ${action.vote.poll}`;
    case 'response': return action.response.response;
    default: return entry.statement?.content ?? '';
  }
}

function Body({ post, onCompose }: { post: Post; onCompose: Compose }) {
  const { entry } = post;
  const action = entry.action;
  switch (action?.kind) {
    case 'poll':
      return <PollResults tally={post.tally!} entry={entry} onCompose={onCompose} />;
    case 'vote':
      return <p>Voted <strong>{action.vote.vote}</strong> on {action.vote.poll} <span className="muted">(poll not found)</span></p>;
    case 'response':
      return <p className="content">{action.response.response}</p>;
    default:
      return <p className="content">{entry.statement?.content}</p>;
  }
}

export function PostCard({ post, onCompose, onFolder, nested = false }: {
  post: Post;
  onCompose: Compose;
  onFolder?: (tag: string) => void;
  nested?: boolean;
}) {
  const { entry } = post;
  const label = KIND_LABELS[entry.action?.kind ?? ''];
  const hash = entry.hash!;

  return (
    <article className={nested ? 'post nested' : 'post'}>
      <Byline entry={entry} />
      {label && !nested && <span className="kind">{label}</span>}
      {post.supersededBy && <span className="kind warn">Superseded</span>}
      {post.context && <span className="kind">Outside this filter, shown for context</span>}
      {!nested && tagsOf(post).map(tag => (
        <button key={tag} className="tag" onClick={() => onFolder?.(tag)}>{tag}</button>
      ))}
      <Body post={post} onCompose={onCompose} />
      <Attachments entry={entry} />
      {/* Polls take votes only. The protocol allows replies to them, but this forum does not offer it. */}
      {entry.action?.kind !== 'poll' && <div className="actions">
        <button onClick={() => onCompose({ kind: 'response', fields: { hash }, context: { author: authorOf(entry), text: excerpt(entry) } })}>
          Reply
        </button>
      </div>}
      {post.replies.map(reply => <PostCard key={reply.entry.key} post={reply} onCompose={onCompose} nested />)}
    </article>
  );
}
