import { createHash, createSign, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { FORUM_ADDRESS } from '../src/config';
import { canonicalizeBody, canonicalizeHeader } from '@email-forum/mail';

export interface Signer {
  domain: string;
  selector: string;
  algorithm: 'rsa-sha256' | 'ed25519-sha256';
  privateKey: KeyObject;
  dnsRecord: string;
}

export function createSigner(domain: string, algorithm: Signer['algorithm'] = 'rsa-sha256'): Signer {
  if (algorithm === 'ed25519-sha256') {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const spki = publicKey.export({ type: 'spki', format: 'der' });
    const p = spki.subarray(spki.length - 32).toString('base64');
    return { domain, selector: 'test', algorithm, privateKey, dnsRecord: `v=DKIM1; k=ed25519; p=${p}` };
  }
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const p = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  return { domain, selector: 'test', algorithm, privateKey, dnsRecord: `v=DKIM1; k=rsa; p=${p}` };
}

export interface EmailOptions {
  from: string;
  to?: string;
  cc?: string;
  subject?: string;
  text: string;
  date?: Date;
  canonicalization?: string;
  signedHeaders?: string;
  extraTags?: string;
  rawContentHeaders?: string;
  rawBody?: string;
}

// Builds a Gmail-shaped multipart/alternative message, signed with signer.
export function signedEmail(signer: Signer, options: EmailOptions): string {
  const date = options.date ?? new Date('2026-11-01T12:00:00Z');
  const boundary = '0000000000005c0787065f2888f4';
  const contentHeader = options.rawContentHeaders ?? `Content-Type: multipart/alternative; boundary="${boundary}"`;
  const body = options.rawBody ?? [
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    // The part is declared UTF-8, and the message is handled as one byte per character.
    Buffer.from(options.text.replace(/\n/g, '\r\n'), 'utf8').toString('latin1'),
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    '',
    '<div dir="ltr">html alternative</div>',
    '',
    `--${boundary}--`,
    ''
  ].join('\r\n');

  const headers = [
    `From: ${options.from}`,
    `Date: ${date.toUTCString()}`,
    `Subject: ${options.subject ?? 'statement'}`,
    `To: ${options.to ?? FORUM_ADDRESS}`,
    ...(options.cc ? [`Cc: ${options.cc}`] : []),
    ...contentHeader.split(/\r\n(?=[^ \t])/)
  ];
  const canonicalization = options.canonicalization ?? 'relaxed/relaxed';
  const [headerMethod, bodyMethod] = canonicalization.split('/');
  const names = (options.signedHeaders ?? 'from:date:subject:to:content-type').split(':');
  const bodyHash = createHash('sha256').update(canonicalizeBody(body, bodyMethod), 'latin1').digest('base64');
  const unsigned = `DKIM-Signature: v=1; a=${signer.algorithm}; c=${canonicalization}; d=${signer.domain}; s=${signer.selector}; ` +
    `t=${Math.floor(date.getTime() / 1000)}; ${options.extraTags ?? ''}h=${names.join(':')};\r\n bh=${bodyHash};\r\n b=`;
  const input = names
    .map(name => headers.find(header => header.toLowerCase().startsWith(name + ':'))!)
    .map(header => canonicalizeHeader(header, headerMethod) + '\r\n')
    .join('') + canonicalizeHeader(unsigned, headerMethod);

  const signature = signer.algorithm === 'rsa-sha256'
    ? createSign('sha256').update(input, 'latin1').sign(signer.privateKey, 'base64')
    : cryptoSign(null, createHash('sha256').update(input, 'latin1').digest(), signer.privateKey).toString('base64');

  return ['Received: from mail.internal (10.0.0.1)', 'Delivered-To: secret@inbox.example', unsigned + signature, ...headers].join('\r\n') +
    '\r\n\r\n' + body;
}
