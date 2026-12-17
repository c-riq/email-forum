// DKIM verification shared by the forum UI and the validation scripts. Not part
// of the Lambda bundle. Built on WebCrypto, which browsers and Node both provide.

import {
  binaryToBytes,
  headerName,
  headerValue,
  parseAddresses,
  parseMessage,
  parseTags,
  selectSignedHeaders,
  signedHeaderNames
} from './mail';

export type DkimStatus = 'pass' | 'fail' | 'key-unavailable';

export interface DkimCheck {
  domain: string;
  selector: string;
  algorithm: string;
  status: DkimStatus;
  detail?: string;
  signedHeaders: string[];
  signedAt?: Date;
  signature?: string;
  signedBodyHash?: string;
  bodyHash?: string;
  signedDataHash?: string;
  keyName?: string;
  publicKey?: string;
  keyBits?: number;
  signatureValid?: boolean;
}

export type TxtResolver = (name: string) => Promise<string[]>;

const BODY_HASH_ALGORITHMS = new Set(['rsa-sha256', 'ed25519-sha256']);
const MIN_RSA_BITS = 1024;

export function canonicalizeHeader(header: string, method: string): string {
  if (method !== 'relaxed') return header;
  const value = header.slice(header.indexOf(':') + 1).replace(/\r\n(?=[ \t])/g, '');
  return headerName(header) + ':' + value.replace(/[ \t]+/g, ' ').trim();
}

export function canonicalizeBody(body: string, method: string): string {
  if (method === 'relaxed') {
    const lines = body.split('\r\n').map(line => line.replace(/[ \t]+/g, ' ').replace(/ $/, ''));
    const relaxed = lines.join('\r\n').replace(/(\r\n)+$/, '');
    return relaxed ? relaxed + '\r\n' : '';
  }
  return body.replace(/(\r\n)+$/, '') + '\r\n';
}

function signingInput(selected: string[], signature: string, method: string): string {
  const unsigned = signature.replace(/([;:]\s*b\s*=)[^;]*/, '$1');
  return selected.map(header => canonicalizeHeader(header, method) + '\r\n').join('') +
    canonicalizeHeader(unsigned, method);
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const bytes = binaryToBytes(atob(base64));
  return new Uint8Array(bytes);
}

function toBase64(buffer: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)));
}

interface KeyVerification {
  valid: boolean;
  keyBits: number;
}

async function verifyRsa(publicKey: Uint8Array<ArrayBuffer>, signature: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<KeyVerification> {
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('spki', publicKey, algorithm, false, ['verify']);
  const keyBits = (key.algorithm as unknown as { modulusLength: number }).modulusLength;
  if (keyBits < MIN_RSA_BITS) throw new Error(`RSA key shorter than ${MIN_RSA_BITS} bits`);
  return { valid: await crypto.subtle.verify(algorithm, key, signature, data), keyBits };
}

// RFC 8463: Ed25519 signs the SHA-256 digest of the signing input.
async function verifyEd25519(publicKey: Uint8Array<ArrayBuffer>, signature: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<KeyVerification> {
  const key = await crypto.subtle.importKey('raw', publicKey, 'Ed25519', false, ['verify']);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return { valid: await crypto.subtle.verify('Ed25519', key, signature, digest), keyBits: 256 };
}

async function verifySignature(
  header: string,
  headers: string[],
  body: string,
  resolveTxt: TxtResolver
): Promise<DkimCheck> {
  const tags = parseTags(headerValue(header));
  const signedHeaders = signedHeaderNames(tags);
  const seconds = Number(tags.t);
  const check: DkimCheck = {
    domain: (tags.d || '').toLowerCase(),
    selector: tags.s || '',
    algorithm: tags.a || '',
    status: 'fail',
    signedHeaders,
    signedAt: tags.t && Number.isFinite(seconds) ? new Date(seconds * 1000) : undefined,
    signature: tags.b,
    signedBodyHash: tags.bh
  };
  const fail = (detail: string): DkimCheck => ({ ...check, status: 'fail', detail });

  if (tags.v !== '1' || !tags.d || !tags.s || !tags.b || !tags.bh) return fail('Malformed signature');
  if (!BODY_HASH_ALGORITHMS.has(check.algorithm)) return fail(`Unsupported algorithm ${check.algorithm}`);
  if (!signedHeaders.includes('from')) return fail('From header is not signed');
  if (tags.l !== undefined) return fail('Signature covers only part of the body (l= tag)');

  const [headerMethod, bodyMethod = 'simple'] = (tags.c || 'simple/simple').split('/');
  const canonicalBody = new Uint8Array(binaryToBytes(canonicalizeBody(body, bodyMethod)));
  check.bodyHash = toBase64(await crypto.subtle.digest('SHA-256', canonicalBody));
  const bodyMatches = check.bodyHash === tags.bh;

  const selected = selectSignedHeaders(headers, signedHeaders);
  const data = new Uint8Array(binaryToBytes(signingInput(selected, header, headerMethod)));
  check.signedDataHash = toBase64(await crypto.subtle.digest('SHA-256', data));

  // A changed body fails either way, but the key is still looked up so the
  // proof can show that the signature itself is intact.
  const unavailable = (detail: string): DkimCheck =>
    bodyMatches ? { ...check, status: 'key-unavailable', detail } : fail('Body hash does not match');

  check.keyName = `${tags.s}._domainkey.${tags.d}`;
  let records: string[];
  try {
    records = await resolveTxt(check.keyName);
  } catch (error) {
    return unavailable(`DNS lookup failed: ${(error as Error).message}`);
  }
  const keyTags = records.map(parseTags).find(record => record.p !== undefined);
  if (!keyTags) return unavailable('No DKIM key in DNS, it may have been rotated');
  if (!keyTags.p) return fail('DKIM key was revoked');
  check.publicKey = keyTags.p;

  try {
    const signature = base64ToBytes(tags.b);
    const publicKey = base64ToBytes(keyTags.p);
    const { valid, keyBits } = check.algorithm === 'rsa-sha256'
      ? await verifyRsa(publicKey, signature, data)
      : await verifyEd25519(publicKey, signature, data);
    check.keyBits = keyBits;
    check.signatureValid = valid;
    if (!bodyMatches) return fail('Body hash does not match');
    return valid ? { ...check, status: 'pass' } : fail('Signature does not match');
  } catch (error) {
    return fail(`Could not verify signature: ${(error as Error).message}`);
  }
}

export async function verifyDkim(raw: string, resolveTxt: TxtResolver): Promise<DkimCheck[]> {
  const { headers, body } = parseMessage(raw);
  const signatures = headers.filter(header => headerName(header) === 'dkim-signature');
  return Promise.all(signatures.map(header => verifySignature(header, headers, body, resolveTxt)));
}

export const aligned = (signer: string, domain: string) => domain === signer || domain.endsWith('.' + signer);

export type SenderFailure = 'dkim-failed' | 'key-unavailable' | 'domain-mismatch';

export interface SenderVerification {
  checks: DkimCheck[];
  from?: string;
  check?: DkimCheck;
  failure?: SenderFailure;
  reason?: string;
}

// A valid signature only identifies the sender if it covers a single From
// address and comes from that address's domain or a parent of it.
export async function verifySender(raw: string, resolveTxt: TxtResolver): Promise<SenderVerification> {
  const { headers } = parseMessage(raw);
  const checks = await verifyDkim(raw, resolveTxt);
  const reject = (failure: SenderFailure, reason: string, from?: string): SenderVerification =>
    ({ checks, from, failure, reason });

  if (checks.length === 0) return reject('dkim-failed', 'No DKIM signature');
  const fromHeaders = headers.filter(header => headerName(header) === 'from');
  if (fromHeaders.length !== 1) return reject('dkim-failed', 'Message must have exactly one From header');

  const passed = checks.filter(check => check.status === 'pass');
  if (passed.length === 0) {
    const missingKey = checks.find(check => check.status === 'key-unavailable');
    if (missingKey) return reject('key-unavailable', missingKey.detail!);
    return reject('dkim-failed', checks[0].detail!);
  }

  const addresses = parseAddresses(headerValue(fromHeaders[0]));
  if (addresses.length !== 1) return reject('dkim-failed', 'From header does not contain a single address');
  const [from] = addresses;

  const fromDomain = from.split('@')[1];
  const check = passed.find(candidate => aligned(candidate.domain, fromDomain));
  if (!check) return reject('domain-mismatch', `Signed by ${passed[0].domain}, but sent from ${fromDomain}`, from);
  return { checks, from, check };
}

// DoH answers may quote and split long TXT records.
function parseTxtData(data: string): string {
  const quoted = data.match(/"(?:[^"\\]|\\.)*"/g);
  return quoted ? quoted.map(part => part.slice(1, -1).replace(/\\(.)/g, '$1')).join('') : data;
}

export function dohResolver(urls: string[]): TxtResolver {
  const cache = new Map<string, Promise<string[]>>();

  async function lookup(name: string): Promise<string[]> {
    let lastError: unknown;
    for (const url of urls) {
      try {
        const response = await fetch(`${url}?name=${encodeURIComponent(name)}&type=TXT`, {
          headers: { accept: 'application/dns-json' }
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const result = (await response.json()) as { Answer?: { type: number; data: string }[] };
        return (result.Answer || []).filter(answer => answer.type === 16).map(answer => parseTxtData(answer.data));
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  }

  return name => {
    if (!cache.has(name)) cache.set(name, lookup(name));
    return cache.get(name)!;
  };
}
