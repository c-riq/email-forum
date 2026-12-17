import { useEffect, useMemo, useState } from 'react';
import { buildEmailBody, parseTags } from './actions';
import type { ActionKind, ComposerFields } from './actions';
import { MAX_ATTACHMENTS, MAX_PDF_BYTES, formatSize, isPdf, pdfName, uploadOf, uploadPdf } from './attachments';
import { FORUM, FORUM_ADDRESS } from './config';
import { Dialog } from './Dialog';
import { OrgPicker } from './OrgPicker';
import { REGISTRY, knownDomains, sendingAdvice } from './registry';
import type { RegistryEntity } from './registry';
import { currentPlatform, prefersMailto } from './platform';

export interface Draft {
  kind: ActionKind;
  fields: ComposerFields;
  // The post a reply or vote refers to, shown in place of its hash.
  context?: { author: string; text: string };
  pdfs?: DraftPdf[];
}

// A PDF uploaded for the statement, which lists it by name, <hash>.pdf.
interface DraftPdf {
  name: string;
  filename: string;
  size: number;
}

interface Field {
  name: string;
  label: string;
  type?: 'text' | 'textarea' | 'datetime-local' | 'checkbox';
  options?: string[];
  placeholder?: string;
}

const hashField: Field = { name: 'hash', label: 'Referenced statement hash' };
// Only new conversations take folders; replies and votes follow their conversation.
const tagsField: Field = { name: 'tags', label: 'Folders', placeholder: 'Comma separated' };

const FORMS: Record<ActionKind, { label: string; fields: Field[] }> = {
  statement: { label: 'Message', fields: [{ name: 'message', label: 'Message', type: 'textarea' }, tagsField] },
  poll: {
    label: 'Poll',
    fields: [
      { name: 'poll', label: 'Question' },
      ...[1, 2, 3, 4, 5].map(i => ({ name: `option${i}`, label: `Option ${i}` })),
      { name: 'deadline', label: 'Voting deadline', type: 'datetime-local' as const },
      { name: 'scope', label: 'Who can vote' },
      { name: 'allowFreeText', label: 'Allow free text votes', type: 'checkbox' as const },
      tagsField
    ]
  },
  vote: {
    label: 'Vote',
    fields: [
      { name: 'pollHash', label: 'Poll id' },
      { name: 'poll', label: 'Poll question' },
      { name: 'vote', label: 'Your vote' }
    ]
  },
  response: { label: 'Reply', fields: [hashField, { name: 'response', label: 'Reply', type: 'textarea' }] }
};

const TITLES: Record<ActionKind, string> = { statement: 'New message', poll: 'New poll', vote: 'Vote', response: 'Reply' };
// Filled in from the post when a reply or vote starts there.
const REFERENCES = ['hash', 'pollHash', 'poll'];

const STORAGE_KEY = 'forum-sender';

interface StoredSender {
  name: string;
  organisation: string;
}

function loadSender(): StoredSender {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    // Earlier versions stored the person's name as author.
    return { name: stored.name ?? stored.author ?? '', organisation: stored.organisation ?? '' };
  } catch {
    return { name: '', organisation: '' };
  }
}

const listJoin = (items: string[]) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;

// Tells the sender which addresses the forum will accept for an organisation.
function SendingHint({ entity }: { entity: RegistryEntity }) {
  const { dkimDomains, representatives } = sendingAdvice(entity);
  const people = representatives.map(({ name, email }) => `${name} (${email})`);
  if (people.length > 0) {
    return (
      <p className="hint">
        {entity.name} publishes only through its registered representatives: {listJoin(people)}. The email must come
        from one of these addresses to be accepted.
      </p>
    );
  }
  return (
    <p className="hint">
      So far no representative has been defined.{' '}
      {dkimDomains.length > 0
        ? <>The email must come from an address at {listJoin(dkimDomains)} to be accepted.</>
        : <>{entity.name}'s email server does not seem to support DKIM, so its mail cannot be verified.
          Please reach out to <a href={`mailto:${FORUM.operator.contact}`}>{FORUM.operator.contact}</a> to
          define a representative with an email address that supports DKIM.</>}
    </p>
  );
}

function subjectLine(kind: ActionKind, fields: ComposerFields): string {
  const summary = fields.poll || fields.message || fields.response || '';
  return `${FORMS[kind].label}: ${summary.split('\n')[0].slice(0, 60)}`;
}

function InputFor({ field, value, onChange }: { field: Field; value: string; onChange: (value: string) => void }) {
  if (field.options) {
    return (
      <select value={value} onChange={event => onChange(event.target.value)}>
        {field.options.map(option => <option key={option} value={option}>{option || 'Not specified'}</option>)}
      </select>
    );
  }
  if (field.type === 'textarea') {
    return <textarea rows={4} value={value} onChange={event => onChange(event.target.value)} />;
  }
  if (field.type === 'checkbox') {
    return <input type="checkbox" checked={value === 'true'} onChange={event => onChange(String(event.target.checked))} />;
  }
  return <input type={field.type ?? 'text'} value={value} placeholder={field.placeholder} onChange={event => onChange(event.target.value)} />;
}

function FolderPicker({ folders, value, onChange }: { folders: string[]; value: string; onChange: (value: string) => void }) {
  const chosen = parseTags(value);
  const toggle = (tag: string) =>
    onChange((chosen.includes(tag) ? chosen.filter(other => other !== tag) : [...chosen, tag]).join(', '));
  if (folders.length === 0) return null;
  return (
    <div className="folder-picker">
      {folders.map(tag => (
        <button key={tag} type="button" aria-pressed={chosen.includes(tag)} onClick={() => toggle(tag)}>{tag}</button>
      ))}
    </div>
  );
}

// Uploaded, still uploading, or the reason the upload failed.
type UploadState = 'uploaded' | 'uploading' | string;

async function readPdf(file: File): Promise<DraftPdf> {
  if (file.size > MAX_PDF_BYTES) throw new Error(`${file.name} is larger than ${formatSize(MAX_PDF_BYTES)}`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isPdf(bytes)) throw new Error(`${file.name} is not a PDF`);
  const name = pdfName(bytes);
  uploadPdf(name, file);
  return { name, filename: file.name, size: bytes.length };
}

// Follows the uploads of the chosen PDFs.
function useUploads(pdfs: DraftPdf[]): Record<string, UploadState> {
  const [states, setStates] = useState<Record<string, UploadState>>({});
  useEffect(() => {
    let current = true;
    const set = (name: string, state: UploadState) => current && setStates(previous => ({ ...previous, [name]: state }));
    for (const { name } of pdfs) {
      const upload = uploadOf(name);
      if (!upload) {
        set(name, 'Not uploaded, remove it and choose it again');
        continue;
      }
      set(name, 'uploading');
      upload.then(() => set(name, 'uploaded'), (error: Error) => set(name, `${error.message}. Remove it and choose it again`));
    }
    return () => { current = false; };
  }, [pdfs]);
  return states;
}

// Anyone may upload. A file stays private until a signed statement lists its hash.
function PdfPicker({ pdfs, uploads, onChange }: {
  pdfs: DraftPdf[];
  uploads: Record<string, UploadState>;
  onChange: (pdfs: DraftPdf[]) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const add = async (files: File[]) => {
    setError(null);
    try {
      if (pdfs.length + files.length > MAX_ATTACHMENTS) throw new Error(`At most ${MAX_ATTACHMENTS} PDFs`);
      const added = await Promise.all(files.map(readPdf));
      onChange([...pdfs, ...added.filter(pdf => !pdfs.some(other => other.name === pdf.name))]);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <div className="pdf-picker">
      <label>PDF attachments
        <input type="file" accept=".pdf,application/pdf" multiple
          onChange={event => { add([...event.target.files!]); event.target.value = ''; }} />
      </label>
      {pdfs.map(pdf => {
        const state = uploads[pdf.name] ?? 'uploading';
        return (
          <p key={pdf.name} className="file-row">
            📄 {pdf.filename} <span className="muted">{formatSize(pdf.size)}</span>
            {state === 'uploaded' ? <span className="result good">✓ Uploaded</span>
              : state === 'uploading' ? <span className="muted">Uploading…</span>
              : <span className="result bad">✗ {state}</span>}
            <button type="button" className="link" onClick={() => onChange(pdfs.filter(other => other !== pdf))}>Remove</button>
          </p>
        );
      })}
      {error && <p className="hint">{error}</p>}
    </div>
  );
}

// Opens as a modal while mounted. Closing keeps the draft, which lives in the parent.
export function Composer({ draft, onDraftChange, folders, onClose }: {
  draft: Draft;
  onDraftChange: (draft: Draft) => void;
  folders: string[];
  onClose: () => void;
}) {
  const [sender, setSender] = useState(loadSender);
  const [time, setTime] = useState(() => new Date());
  const [copied, setCopied] = useState(false);
  const [mailtoFirst] = useState(() => prefersMailto(currentPlatform()));
  const { kind, fields, context } = draft;
  // A vote is a plain answer, so it takes no files.
  const pdfs = useMemo(() => (kind === 'vote' ? [] : draft.pdfs ?? []), [kind, draft.pdfs]);
  const uploads = useUploads(pdfs);
  const uploading = pdfs.some(pdf => uploads[pdf.name] !== 'uploaded');
  const form = FORMS[kind];
  const entity = REGISTRY.find(candidate => candidate.name === sender.organisation && knownDomains(candidate).length > 0);

  useEffect(() => { localStorage.setItem(STORAGE_KEY, JSON.stringify(sender)); }, [sender]);
  useEffect(() => { setTime(new Date()); setCopied(false); }, [draft, sender]);

  const { body, error } = useMemo(() => {
    try {
      if (uploading) throw new Error('The email is ready once the PDFs are uploaded');
      const organisation = entity && { name: entity.name, domain: knownDomains(entity)[0].domain };
      return { body: buildEmailBody({ name: sender.name, organisation }, kind, fields, time, pdfs.map(pdf => pdf.name)), error: null };
    } catch (err) {
      return { body: null, error: (err as Error).message.split('\n')[0] };
    }
  }, [sender, entity, kind, fields, pdfs, uploading, time]);

  const setField = (name: string, value: string) => onDraftChange({ ...draft, fields: { ...fields, [name]: value } });
  // Folders carry over between a message and a poll.
  const setKind = (next: ActionKind) =>
    onDraftChange({ kind: next, fields: fields.tags ? { tags: fields.tags } : {}, pdfs: draft.pdfs });
  const copy = async () => {
    await navigator.clipboard.writeText(body!);
    setCopied(true);
  };
  const mailto = body && `mailto:${FORUM_ADDRESS}?subject=${encodeURIComponent(subjectLine(kind, fields))}` +
    `&body=${encodeURIComponent(body.replace(/\n/g, '\r\n'))}`;
  // The preferred way to send comes last, as the primary button.
  const mailLink = <a className={mailtoFirst ? 'button primary' : 'button'} href={mailto ?? undefined}>Open in mail app</a>;
  const copyButton = (
    <button type="button" className={mailtoFirst ? undefined : 'primary'} onClick={copy}>{copied ? 'Copied' : 'Copy email body'}</button>
  );
  const shown = form.fields.filter(field => !(context && REFERENCES.includes(field.name)));

  const footer = (
    <>
      {error
        ? <p className="hint">{error}</p>
        : <p className="hint">
          {mailtoFirst
            ? 'Open it in your mail app and send it unchanged'
            : <>Paste it into a new email as the only text, to <strong>{FORUM_ADDRESS}</strong></>}
          , from an address the hint above accepts. Your address and message become public and cannot be removed from copies.
        </p>}
      {!error && pdfs.length > 0 && <p className="hint">
        The statement lists the {pdfs.length === 1 ? 'PDF' : 'PDFs'} by hash, so do not attach {pdfs.length === 1 ? 'it' : 'them'} to the email.
        {pdfs.length === 1 ? ' It becomes' : ' They become'} public when your statement arrives, with any author names or comments inside.
      </p>}
      <p className="hint">After sending, it may take about 2 minutes for your message to appear here. You may need to refresh the page.</p>
      <div className="actions">
        <button type="button" onClick={onClose}>Close</button>
        <span className="spacer" />
        {body
          ? <>
            {mailtoFirst ? copyButton : mailLink}
            {mailtoFirst ? mailLink : copyButton}
          </>
          : <button type="button" className="primary" disabled>{mailtoFirst ? 'Open in mail app' : 'Copy email body'}</button>}
      </div>
    </>
  );

  return (
    <Dialog title={TITLES[kind]} className="composer" onClose={onClose} footer={footer}>
      {(kind === 'statement' || kind === 'poll') && (
        <div className="segmented" role="group" aria-label="Type">
          {(['statement', 'poll'] as const).map(option => (
            <button key={option} type="button" aria-pressed={kind === option} onClick={() => setKind(option)}>
              {FORMS[option].label}
            </button>
          ))}
        </div>
      )}
      {context && (
        <blockquote className="context">
          <span className="muted">{kind === 'vote' ? 'Poll by' : 'Replying to'} {context.author}</span>
          <p>{context.text}</p>
        </blockquote>
      )}

      {shown.map(field => (
        <label key={field.name} className={field.type === 'checkbox' ? 'inline' : undefined}>{field.label}
          <InputFor field={field} value={fields[field.name] ?? ''}
            onChange={value => setField(field.name, value)} />
          {field === tagsField && <FolderPicker folders={folders} value={fields.tags ?? ''} onChange={value => setField('tags', value)} />}
        </label>
      ))}

      {kind !== 'vote' && <PdfPicker pdfs={pdfs} uploads={uploads} onChange={next => onDraftChange({ ...draft, pdfs: next })} />}

      <fieldset className="sender">
        <legend>Sending as</legend>
        <label>Organisation
          <OrgPicker value={entity} onChange={organisation => setSender({ ...sender, organisation })} />
        </label>
        {entity && <SendingHint entity={entity} />}
        <label>Your name (signing representative)
          <input value={sender.name} onChange={event => setSender({ ...sender, name: event.target.value })} />
        </label>
      </fieldset>

      {body && (
        <details className="preview-box">
          <summary>Preview the email</summary>
          <pre className="preview">{body}</pre>
        </details>
      )}
    </Dialog>
  );
}
