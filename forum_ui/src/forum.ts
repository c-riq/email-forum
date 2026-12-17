import {
  bytesToBinary,
  extractPlainText,
  extractStatement,
  findHeader,
  isAddressedTo,
  parseMessage,
  selectSignedHeaders,
  verifySender
} from '@email-forum/mail';
import type { DkimCheck, TxtResolver } from '@email-forum/mail';
import { parseStatement } from 'stated-protocol';
import type { Statement } from 'stated-protocol';
import { parseAction, statementHash } from './actions';
import type { Action } from './actions';
import { FORUM_ADDRESS, FORUM_ADDRESSES } from './config';

export type Trust =
  | 'verified'
  | 'domain-mismatch'
  | 'dkim-failed'
  | 'key-unavailable'
  | 'wrong-recipient'
  | 'invalid-statement';

export interface ForumEntry {
  key: string;
  trust: Trust;
  reason?: string;
  checks: DkimCheck[];
  check?: DkimCheck;
  from?: string;
  identity?: string;
  // The organisation domain a registered representative published for.
  representing?: string;
  sharedDomain: boolean;
  subject?: string;
  signedAt?: Date;
  text?: string;
  hash?: string;
  statement?: Statement;
  action?: Action;
}

// On these domains DKIM proves the mailbox, not an organisation.
const SHARED_DOMAINS = new Set([
  'aol.com', 'gmail.com', 'gmx.de', 'gmx.net', 'googlemail.com', 'hotmail.com', 'icloud.com',
  'outlook.com', 'proton.me', 'protonmail.com', 'web.de', 'yahoo.com'
]);

// Lists the domains an address may publish for as a representative.
export type Representation = (from: string) => string[];

export async function readEmail(
  key: string,
  bytes: Uint8Array,
  resolveTxt: TxtResolver,
  represents: Representation = () => []
): Promise<ForumEntry> {
  const raw = bytesToBinary(bytes);
  const { headers, body } = parseMessage(raw);
  const { checks, from, check, failure, reason } = await verifySender(raw, resolveTxt);
  const entry: ForumEntry = { key, trust: 'dkim-failed', checks, from, check, sharedDomain: false };
  const reject = (trust: Trust, reason: string): ForumEntry => ({ ...entry, trust, reason });

  if (failure) return reject(failure, reason!);

  const fromDomain = from!.split('@')[1];

  // Everything below reads only what the signature covers.
  const signed = selectSignedHeaders(headers, check!.signedHeaders);
  entry.sharedDomain = SHARED_DOMAINS.has(fromDomain);
  entry.identity = entry.sharedDomain ? from : fromDomain;
  entry.subject = findHeader(signed, 'subject');
  if (!isAddressedTo(signed, FORUM_ADDRESSES)) {
    return reject('wrong-recipient', `Not addressed to ${FORUM_ADDRESS}`);
  }

  const date = new Date(findHeader(signed, 'date') || NaN);
  entry.signedAt = check!.signedAt ?? (isNaN(date.getTime()) ? undefined : date);

  const text = extractPlainText(signed, body);
  entry.text = (text !== null && extractStatement(text)) || undefined;
  if (!entry.text) return reject('invalid-statement', 'Mail body does not open with a statement');
  entry.hash = statementHash(entry.text);

  try {
    const statement = parseStatement({ statement: entry.text });
    entry.statement = statement;
    entry.action = parseAction(statement);
  } catch (error) {
    return reject('invalid-statement', (error as Error).message.split('\n')[0]);
  }

  const domain = entry.statement.domain.toLowerCase();
  if (domain !== fromDomain && domain !== check!.domain) {
    if (!represents(from!).includes(domain)) {
      return reject('domain-mismatch', `Statement claims ${domain}, but was signed for ${check!.domain}`);
    }
    // A representative counts as the organisation, so its votes count once.
    entry.representing = domain;
    entry.identity = domain;
  }
  return { ...entry, trust: 'verified' };
}

export async function listEmailKeys(bucketUrl: string): Promise<string[]> {
  const keys: string[] = [];
  let token: string | null = null;
  do {
    const query = new URLSearchParams({ 'list-type': '2', prefix: 'emails/' });
    if (token) query.set('continuation-token', token);
    const response = await fetch(`${bucketUrl}/?${query}`);
    if (!response.ok) throw new Error(`Listing emails failed: HTTP ${response.status}`);
    const xml = new DOMParser().parseFromString(await response.text(), 'application/xml');
    keys.push(...Array.from(xml.getElementsByTagName('Key'), node => node.textContent!));
    token = xml.getElementsByTagName('NextContinuationToken')[0]?.textContent ?? null;
  } while (token);
  return keys;
}

const CONCURRENCY = 8;

export async function loadEntries(
  bucketUrl: string,
  resolveTxt: TxtResolver,
  onProgress: (done: number, total: number) => void,
  represents?: Representation
): Promise<ForumEntry[]> {
  const keys = await listEmailKeys(bucketUrl);
  const entries: ForumEntry[] = [];
  let next = 0;

  async function worker() {
    while (next < keys.length) {
      const key = keys[next++];
      const response = await fetch(`${bucketUrl}/${key}`);
      if (!response.ok) throw new Error(`Fetching ${key} failed: HTTP ${response.status}`);
      entries.push(await readEmail(key, new Uint8Array(await response.arrayBuffer()), resolveTxt, represents));
      onProgress(entries.length, keys.length);
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return entries;
}
