import { describe, expect, it } from 'vitest';
import { extractPlainText, extractStatement, parseMessage } from '@email-forum/mail';
import { statementHash } from './actions';

// One test group per rule in docs/statement-extraction.md, numbered the same.

const HEAD = 'Stated protocol version: 5.3\nPublishing domain: acme.example\nAuthor: Acme\nStatement content:\n';
const plain = (raw: string) => {
  const { headers, body } = parseMessage(raw);
  return extractPlainText(headers, body);
};
const crlf = (text: string) => text.replace(/\n/g, '\r\n');

describe('1. only signed headers are used', () => {
  it('reads the body as text/plain when no Content-Type is given', () => {
    expect(plain(crlf('Subject: x\n\nHello'))).toBe('Hello');
  });
});

describe('2. the first plain-text part is taken', () => {
  const multipart = (parts: string, boundary = 'b') =>
    crlf(`Content-Type: multipart/alternative; boundary="${boundary}"\n\npreamble\n${parts}`);

  it('takes the first text/plain part and never HTML', () => {
    const raw = multipart('--b\nContent-Type: text/html\n\n<b>html</b>\n--b\nContent-Type: text/plain\n\nplain\n--b--\n');
    expect(plain(raw)).toBe('plain');
  });

  it('accepts boundary lines with trailing spaces and ignores text before the first one', () => {
    expect(plain(multipart('--b  \nContent-Type: text/plain\n\nplain\n--b--\t\n'))).toBe('plain');
  });

  it('skips attachments', () => {
    const raw = multipart('--b\nContent-Type: text/plain\nContent-Disposition: attachment\n\nfile\n--b\nContent-Type: text/plain\n\nbody\n--b--\n');
    expect(plain(raw)).toBe('body');
  });

  it('searches nested parts, at most 5 levels deep', () => {
    const nest = (depth: number): string => depth === 0
      ? 'Content-Type: text/plain\n\ndeep'
      : `Content-Type: multipart/mixed; boundary="b${depth}"\n\n--b${depth}\n${nest(depth - 1)}\n--b${depth}--`;
    expect(plain(crlf(nest(5)))).toBe('deep');
    expect(plain(crlf(nest(6)))).toBeNull();
  });

  it('has no statement without a plain-text part', () => {
    expect(plain(multipart('--b\nContent-Type: text/html\n\n<b>html</b>\n--b--\n'))).toBeNull();
  });
});

describe('3. the part is decoded', () => {
  const part = (headers: string, body: string) => plain(crlf(`${headers}\n\n`) + body);

  it('decodes quoted-printable: trailing spaces, soft breaks, then =XX', () => {
    expect(part('Content-Transfer-Encoding: Quoted-Printable', 'a  \r\nlong=\r\nline =C3=A9')).toBe('a\r\nlongline é');
  });

  it('decodes base64, ignoring whitespace, and rejects invalid base64', () => {
    expect(part('Content-Transfer-Encoding: base64', 'SGVs\r\nbG8=')).toBe('Hello');
    expect(part('Content-Transfer-Encoding: base64', '***')).toBeNull();
  });

  it('uses the declared charset, UTF-8 by default and for unknown ones', () => {
    expect(part('Content-Type: text/plain; charset=iso-8859-1', '\xe9')).toBe('é');
    expect(part('Content-Type: text/plain', '\xc3\xa9')).toBe('é');
    expect(part('Content-Type: text/plain; charset=nonsense', '\xc3\xa9')).toBe('é');
  });
});

describe('4. the text is normalised', () => {
  it('turns CR LF into LF and no-break spaces into spaces, and drops leading whitespace', () => {
    const text = '\r\n \r\n' + crlf(HEAD) + '    Hi';
    expect(extractStatement(text)).toBe(HEAD + '    Hi\n');
  });

  it('changes no other character', () => {
    expect(extractStatement(HEAD + '    a\tb c')).toBe(HEAD + '    a\tb c\n');
  });
});

describe('5. the statement must open the text', () => {
  it('rejects text before the statement, and any other spelling of the prefix', () => {
    expect(extractStatement('Hello\n\n' + HEAD + '    Hi')).toBeNull();
    expect(extractStatement(HEAD.replace('Stated protocol', 'stated protocol') + '    Hi')).toBeNull();
    expect(extractStatement(HEAD.replace('version: ', 'version:  ') + '    Hi')).not.toBeNull();
    expect(extractStatement(HEAD.replace('version: ', 'version:') + '    Hi')).toBeNull();
  });
});

describe('6. the statement ends at the first blank line', () => {
  it('drops everything after a line holding only spaces and tabs', () => {
    expect(extractStatement(HEAD + '    Hi\n \t \n--\nSignature')).toBe(HEAD + '    Hi\n');
  });

  it('removes trailing whitespace at the end', () => {
    expect(extractStatement(HEAD + '    Hi   \n\n\n')).toBe(HEAD + '    Hi\n');
  });
});

describe('7. wrapped lines are joined', () => {
  it('joins a line starting with no field and no indentation to the line before, with one space', () => {
    expect(extractStatement(HEAD + '    A long line   \n   wrapped  \nhere')).toBe(HEAD + '    A long line wrapped here\n');
  });

  it('keeps lines that start with a field or four spaces', () => {
    const text = 'Stated protocol version: 5.3\nPublishing domain: acme.example\nAuthor: Acme\n' +
      'Authorized signing representative: Ada\nTime: Sun, 01 Nov 2026 10:00:00 GMT\nTags: a, b\n' +
      'Superseded statement: x\nStatement content:\n    Hi\nTranslation de:\n    Hallo\nAttachments: a.pdf\n';
    expect(extractStatement(text)).toBe(text);
  });
});

describe('8. a line break ends the statement', () => {
  it('adds exactly one LF', () => {
    expect(extractStatement(HEAD + '    Hi')).toMatch(/Hi\n$/);
    expect(extractStatement(HEAD + '    Hi')).not.toMatch(/\n\n$/);
  });
});

describe('9. length limit', () => {
  it('accepts 3000 characters and rejects more', () => {
    const fill = (total: number) => HEAD + '    ' + 'x'.repeat(total - HEAD.length - 5);
    expect(extractStatement(fill(3000))!.length).toBe(3000);
    expect(extractStatement(fill(3001))).toBeNull();
  });
});

describe('10. hash', () => {
  it('is the URL-safe base64 SHA-256 of the UTF-8 bytes, without padding', () => {
    expect(statementHash('abc')).toBe('ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0');
  });
});

describe('the example in the documentation', () => {
  it('reads as documented', () => {
    const nbsp = ' '.repeat(4);
    const text = 'Stated protocol version: 5.3\r\nPublishing domain: globalcoordination.org\r\nAuthor: GlobalCoordination.org\r\n' +
      `Statement content:\r\n${nbsp}A long line the mail client has\r\nwrapped  \r\n\r\n-- \r\nSent from my phone\r\n`;
    expect(extractStatement(text)).toBe('Stated protocol version: 5.3\nPublishing domain: globalcoordination.org\n' +
      'Author: GlobalCoordination.org\nStatement content:\n    A long line the mail client has wrapped\n');
  });
});
