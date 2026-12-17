// Dependency-free mail parsing shared by the Lambda (decides what gets published)
// and the forum UI (reads what was published). Messages are "binary strings"
// with one char per byte, so DKIM hashing stays byte-exact.

const STATEMENT_PREFIX = 'Stated protocol version: ';
const MAX_STATEMENT_LENGTH = 3000;
const MAX_PUBLIC_BYTES = 1024 * 1024;
const MAX_MIME_DEPTH = 5;

const STATEMENT_LINE =
  /^( {4}|Stated protocol version: |Publishing domain: |Author: |Authorized signing representative: |Time: |Tags: |Superseded statement: |Statement content:|Translation [a-z]{2,3}:|Attachments: )/;

export interface Message {
  headers: string[];
  body: string;
}

export function bytesToBinary(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return binary;
}

export function binaryToBytes(binary: string): Uint8Array {
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i) & 255;
  }
  return bytes;
}

export function parseMessage(raw: string): Message {
  const text = raw.includes('\r\n') ? raw : raw.replace(/\n/g, '\r\n');
  if (text.startsWith('\r\n')) {
    return { headers: [], body: text.slice(2) };
  }
  const end = text.indexOf('\r\n\r\n');
  const head = end === -1 ? text : text.slice(0, end);
  return {
    headers: head.split(/\r\n(?=[^ \t])/),
    body: end === -1 ? '' : text.slice(end + 4)
  };
}

export function headerName(header: string): string {
  return header.slice(0, header.indexOf(':')).trim().toLowerCase();
}

export function headerValue(header: string): string {
  return header.slice(header.indexOf(':') + 1).replace(/\r\n/g, '').trim();
}

export function findHeader(headers: string[], name: string): string | undefined {
  const header = headers.find(h => headerName(h) === name);
  return header === undefined ? undefined : headerValue(header);
}

export function parseTags(value: string): Record<string, string> {
  const tags: Record<string, string> = Object.create(null);
  for (const part of value.split(';')) {
    const eq = part.indexOf('=');
    if (eq !== -1) {
      tags[part.slice(0, eq).trim()] = part.slice(eq + 1).replace(/\s+/g, '');
    }
  }
  return tags;
}

export function signedHeaderNames(tags: Record<string, string>): string[] {
  return (tags.h || '').split(':').map(name => name.trim().toLowerCase()).filter(Boolean);
}

// RFC 6376 5.4.2: each listed name consumes the bottom-most unused instance.
export function selectSignedHeaders(headers: string[], names: string[]): string[] {
  const used = new Set<number>();
  const selected: string[] = [];
  for (const name of names) {
    for (let i = headers.length - 1; i >= 0; i--) {
      if (!used.has(i) && headerName(headers[i]) === name) {
        used.add(i);
        selected.push(headers[i]);
        break;
      }
    }
  }
  return selected;
}

export function parseAddresses(value: string): string[] {
  const addresses = value
    .replace(/"(?:[^"\\]|\\.)*"/g, '')
    .replace(/\([^)]*\)/g, '')
    .match(/[^\s<>,;:"]+@[^\s<>,;:"]+/g);
  return (addresses || []).map(address => address.toLowerCase());
}

// A statement must be addressed directly to the forum, so only To counts, not Cc
// or Bcc. Any of the forum's addresses will do.
export function isAddressedTo(signedHeaders: string[], addresses: string[]): boolean {
  const wanted = addresses.map(address => address.toLowerCase());
  return signedHeaders
    .filter(header => headerName(header) === 'to')
    .some(header => parseAddresses(headerValue(header)).some(address => wanted.includes(address)));
}

function headerParam(value: string, name: string): string | undefined {
  const match = value.match(new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i'));
  return match ? match[1] ?? match[2] : undefined;
}

function splitMultipart(body: string, boundary: string): string[] {
  const parts: string[] = [];
  let current: string[] | null = null;
  for (const line of body.split('\r\n')) {
    const trimmed = line.trimEnd();
    const closing = trimmed === `--${boundary}--`;
    if (closing || trimmed === `--${boundary}`) {
      if (current) parts.push(current.join('\r\n'));
      if (closing) break;
      current = [];
    } else if (current) {
      current.push(line);
    }
  }
  return parts;
}

function decodeQuotedPrintable(body: string): string {
  return body
    .replace(/[ \t]+\r\n/g, '\r\n')
    .replace(/=\r\n/g, '')
    .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function decodeText(body: string, encoding: string | undefined, charset: string | undefined): string | null {
  let binary = body;
  const transfer = (encoding || '7bit').trim().toLowerCase();
  if (transfer === 'quoted-printable') {
    binary = decodeQuotedPrintable(body);
  } else if (transfer === 'base64') {
    try {
      binary = atob(body.replace(/\s/g, ''));
    } catch {
      return null;
    }
  }
  const bytes = binaryToBytes(binary);
  try {
    return new TextDecoder(charset || 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

// Returns the first text/plain part. Pass only headers covered by a DKIM
// signature: unsigned MIME headers could otherwise change how the body decodes.
export function extractPlainText(headers: string[], body: string, depth = 0): string | null {
  const contentType = findHeader(headers, 'content-type') || 'text/plain';
  const type = contentType.split(';')[0].trim().toLowerCase();

  if (type.startsWith('multipart/')) {
    const boundary = headerParam(contentType, 'boundary');
    if (!boundary || depth >= MAX_MIME_DEPTH) return null;
    for (const part of splitMultipart(body, boundary)) {
      const parsed = parseMessage(part);
      const text = extractPlainText(parsed.headers, parsed.body, depth + 1);
      if (text !== null) return text;
    }
    return null;
  }

  const disposition = findHeader(headers, 'content-disposition') || '';
  if (type !== 'text/plain' || disposition.toLowerCase().startsWith('attachment')) return null;
  return decodeText(body, findHeader(headers, 'content-transfer-encoding'), headerParam(contentType, 'charset'));
}

// Mail clients hard-wrap long lines and swap spaces for NBSP. Every line of a
// statement starts with a known field or indentation, so anything else is a
// wrapped continuation of the previous line.
function unwrapStatement(block: string): string {
  const lines: string[] = [];
  for (const line of block.split('\n').map(l => l.trimEnd())) {
    if (lines.length > 0 && !STATEMENT_LINE.test(line)) {
      lines[lines.length - 1] += ' ' + line.trimStart();
    } else {
      lines.push(line);
    }
  }
  return lines.join('\n') + '\n';
}

// A statement must open the mail body, so quoting one in a normal mail does not
// publish that mail. It ends at the first blank line, which drops mail signatures.
export function extractStatement(text: string): string | null {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\u00a0/g, ' ').trimStart();
  if (!normalized.startsWith(STATEMENT_PREFIX)) return null;
  const statement = unwrapStatement(normalized.split(/\n[ \t]*\n/)[0].trimEnd());
  return statement.length <= MAX_STATEMENT_LENGTH ? statement : null;
}

export function stripUnsignedHeaders(headers: string[]): string[] {
  const keep = new Set(['dkim-signature']);
  for (const header of headers) {
    if (headerName(header) === 'dkim-signature') {
      signedHeaderNames(parseTags(headerValue(header))).forEach(name => keep.add(name));
    }
  }
  return headers.filter(header => keep.has(headerName(header)));
}

// Public copy of a statement mail sent to the forum, or null if it must stay private.
// Headers outside the DKIM signatures (Received, Delivered-To, ...) are removed,
// which leaves the signatures verifiable.
export function toPublicEmail(raw: Uint8Array, forumAddresses: string[]): Uint8Array | null {
  if (raw.length > MAX_PUBLIC_BYTES) return null;
  const { headers, body } = parseMessage(bytesToBinary(raw));
  const kept = stripUnsignedHeaders(headers);
  if (!kept.some(header => headerName(header) === 'dkim-signature')) return null;

  if (!isAddressedTo(selectSignedHeaders(kept, ['to']), forumAddresses)) return null;

  const mimeHeaders = selectSignedHeaders(kept, ['content-type', 'content-transfer-encoding']);
  const text = extractPlainText(mimeHeaders, body);
  if (text === null || extractStatement(text) === null) return null;

  return binaryToBytes(kept.join('\r\n') + '\r\n\r\n' + body);
}
