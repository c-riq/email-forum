import { dohResolver } from '@email-forum/mail';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { UNFILED, aggregate, folders, inFolder } from './aggregate';
import { AuthenticationPage } from './Authentication';
import { Composer } from './Composer';
import type { Draft } from './Composer';
import { BUCKET_URL, DOH_URLS, FORUM, SOURCE_URL } from './config';
import { loadEntries } from './forum';
import type { ForumEntry } from './forum';
import { Filter, GroupsPage } from './Groups';
import { PostCard } from './Posts';
import { allGroups, fromRegistry, hiddenReason, inGroups, representedDomains } from './registry';
import type { Group } from './registry';
import { LOGO } from './instance';

export function App() {
  const { operator } = FORUM;
  const [entries, setEntries] = useState<ForumEntry[] | null>(null);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // A new message or poll, kept while replies and votes are written.
  const [draft, setDraft] = useState<Draft>({ kind: 'statement', fields: {} });
  // A reply or vote, which belongs to its post.
  const [reply, setReply] = useState<Draft | null>(null);
  const [page, setPage] = useState<'forum' | 'groups' | 'authentication'>('forum');
  const [groups, setGroups] = useState<Group[]>(allGroups);
  const [folder, setFolder] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    setProgress(null);
    setLoading(true);
    try {
      const resolver = dohResolver(DOH_URLS);
      const loaded = await loadEntries(BUCKET_URL, resolver, (done, total) => setProgress([done, total]), representedDomains);
      const listed = fromRegistry();
      const dropped = loaded.filter(entry => !listed(entry));
      // Warnings show at the browser's default log level, unlike console.debug.
      console.info(`[forum] ${loaded.length} emails loaded, ${loaded.length - dropped.length} shown, ${dropped.length} rejected`);
      for (const entry of dropped) {
        const { label, detail } = hiddenReason(entry);
        console.warn(`[forum] rejected: ${label}. ${detail}`, { key: entry.key, from: entry.from, subject: entry.subject, signedAt: entry.signedAt, entry });
      }
      setEntries(loaded.filter(listed));
    } catch (err) {
      setError((err as Error).message);
    }
    setProgress(null);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const forum = useMemo(() => aggregate(entries ?? [], new Date(), inGroups(groups)), [entries, groups]);
  const folderList = folders(forum.posts);
  if (folder && !folderList.some(({ tag }) => tag === folder)) folderList.push({ tag: folder, count: 0 });
  const unfiled = forum.posts.filter(inFolder(UNFILED)).length;
  const shown = forum.posts.filter(inFolder(folder));
  const refreshLabel = loading ? (progress ? `Verifying ${progress[0]} of ${progress[1]}` : 'Loading') : 'Refresh';

  // Reopening the reply to the same post keeps what was typed.
  const compose = (next: Draft) => {
    const same = reply?.kind === 'response' && next.kind === 'response' && reply.fields.hash === next.fields.hash;
    if (!same) setReply(next);
    setComposing(true);
  };
  const write = () => {
    setReply(null);
    setComposing(true);
  };

  // Opening a folder files a new conversation there unless folders were already chosen.
  const openFolder = (next: string | null) => {
    setFolder(next);
    if (next && !draft.fields.tags) {
      setDraft({ ...draft, fields: { ...draft.fields, tags: next } });
    }
  };

  return (
    <>
      <header className="masthead">
        <div className="wrap">
          <a className="brand" href={operator.url}>
            <img src={LOGO} alt={operator.name} width={48} height={48} />
          </a>
          <div className="title">
            <p className="eyebrow">{FORUM.eyebrow}</p>
            <h1>{FORUM.title}{FORUM.badge && <> <span className="poc">{FORUM.badge}</span></>}</h1>
          </div>
        </div>
      </header>

      <nav className="tabs" aria-label="Pages">
        <div className="wrap">
          <button aria-current={page === 'forum' ? 'page' : undefined} onClick={() => setPage('forum')}>Forum</button>
          <button aria-current={page === 'authentication' ? 'page' : undefined} onClick={() => setPage('authentication')}>Authentication</button>
          <button aria-current={page === 'groups' ? 'page' : undefined} onClick={() => setPage('groups')}>Groups and DKIM keys</button>
        </div>
      </nav>

      <div className="page">
        {page === 'groups' && <GroupsPage />}
        {page === 'authentication' && <AuthenticationPage />}
        {page === 'forum' && <main className="forum">
            <Filter groups={groups} onChange={setGroups}>
              <button className="icon-button refresh" onClick={load} disabled={loading} aria-label={refreshLabel} title={refreshLabel}>
                <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                  <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                  <path d="M12.6 1.6v3.2H9.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              <button className="primary write" onClick={write}>Write</button>
            </Filter>
            {folderList.length > 0 && <nav className="pages folders" aria-label="Folders">
              <button aria-current={folder === null ? 'page' : undefined} onClick={() => openFolder(null)}>
                All <span className="muted">{forum.posts.length}</span>
              </button>
              {folderList.map(({ tag, count }) => (
                <button key={tag} aria-current={folder === tag ? 'page' : undefined} onClick={() => openFolder(tag)}>
                  {tag} <span className="muted">{count}</span>
                </button>
              ))}
              {(unfiled > 0 || folder === UNFILED) && (
                <button aria-current={folder === UNFILED ? 'page' : undefined} onClick={() => openFolder(UNFILED)}>
                  No folder <span className="muted">{unfiled}</span>
                </button>
              )}
            </nav>}
            {error && <p className="notice error">Could not load emails: {error}</p>}
            {entries === null && !error && <p className="notice">Loading emails…</p>}
            {entries?.length === 0 && <p className="notice">
              No statements yet. <button className="link" onClick={write}>Write the first one.</button>
            </p>}
            {entries && entries.length > 0 && shown.length === 0 && <p className="notice">Nothing here yet from this filter.</p>}
            {shown.map(post => <PostCard key={post.entry.key} post={post} onCompose={compose} onFolder={openFolder} />)}
        </main>}
        {composing && (
          <Composer draft={reply ?? draft} onDraftChange={reply ? setReply : setDraft} folders={folderList.map(({ tag }) => tag)}
            onClose={() => setComposing(false)} />
        )}
      </div>

      <footer className="footer">
        <div className="wrap">
          <a href={operator.url}>
            <img src={LOGO} alt={operator.name} width={64} height={64} />
          </a>
          <div>
            <p>
              Contact: <a href={`mailto:${operator.contact}`}>{operator.contact}</a>
              {' • '}
              <a href={operator.url}>{operator.name}</a>
              {' • '}
              <a href={SOURCE_URL}>Source code</a>
            </p>
            <p>{operator.copyright}</p>
            <p className="operator">
              {operator.legal}
              {' • '}
              <a href={operator.legalUrl}>{new URL(operator.legalUrl).host}</a>
            </p>
          </div>
        </div>
      </footer>
    </>
  );
}
