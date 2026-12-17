import { buildPollContent, buildStatement, buildVoteContent, sha256 } from 'stated-protocol';
import { describe, expect, it } from 'vitest';
import { binaryToBytes, bytesToBinary, extractStatement, parseMessage, parseTags, stripUnsignedHeaders, toPublicEmail } from '@email-forum/mail';
import type { TxtResolver } from '@email-forum/mail';
import { createSigner, signedEmail } from '../dev/testEmail';
import type { EmailOptions, Signer } from '../dev/testEmail';
import { FORUM_ADDRESS } from './config';
import { readEmail } from './forum';

const acme = createSigner('acme.example');
const other = createSigner('other.example');
const time = new Date('2026-11-01T10:00:00Z');
const statementFor = (domain: string, content = 'Hello forum') =>
  buildStatement({ domain, author: 'Ada', time, content });
const statement = statementFor('acme.example');

const dns = (...signers: Signer[]): TxtResolver => async name => {
  const signer = signers.find(s => name === `${s.selector}._domainkey.${s.domain}`);
  return signer ? [signer.dnsRecord] : [];
};
const read = (raw: string, resolver = dns(acme, other)) => readEmail('emails/x.eml', binaryToBytes(raw), resolver);
const email = (options: Partial<EmailOptions> = {}, signer = acme) =>
  signedEmail(signer, { from: 'Ada <ada@acme.example>', text: statement, ...options });

describe('DKIM verification', () => {
  it.each(['relaxed/relaxed', 'relaxed/simple', 'simple/simple'])('accepts %s', async canonicalization => {
    const entry = await read(email({ canonicalization }));
    expect(entry.trust).toBe('verified');
    expect(entry.identity).toBe('acme.example');
    expect(entry.from).toBe('ada@acme.example');
    expect(entry.hash).toBe(sha256(statement));
  });

  it('accepts ed25519-sha256', async () => {
    const signer = createSigner('acme.example', 'ed25519-sha256');
    expect((await read(email({}, signer), dns(signer))).trust).toBe('verified');
  });

  it('rejects a changed body', async () => {
    const entry = await read(email().replace('Hello forum', 'Hello evil'));
    expect(entry).toMatchObject({ trust: 'dkim-failed', reason: 'Body hash does not match' });
  });

  it('rejects changed signed headers', async () => {
    const entry = await read(email().replace('From: Ada <ada@acme.example>', 'From: Eve <eve@acme.example>'));
    expect(entry).toMatchObject({ trust: 'dkim-failed', reason: 'Signature does not match' });
  });

  it('rejects a signature from another key', async () => {
    const entry = await read(email(), dns({ ...acme, dnsRecord: other.dnsRecord }));
    expect(entry.trust).toBe('dkim-failed');
  });

  it('rejects partial body signatures', async () => {
    const entry = await read(email({ extraTags: 'l=10; ' }));
    expect(entry.reason).toMatch(/l= tag/);
  });

  it('requires the From header to be signed', async () => {
    const entry = await read(email({ signedHeaders: 'date:subject:to:content-type' }));
    expect(entry.reason).toBe('From header is not signed');
  });

  it('rejects a second From header added above the signed one', async () => {
    const entry = await read('From: Boss <boss@acme.example>\r\n' + email());
    expect(entry.reason).toBe('Message must have exactly one From header');
  });

  it('rejects unsigned mail', async () => {
    const entry = await read('From: ada@acme.example\r\nSubject: x\r\n\r\n' + statement);
    expect(entry).toMatchObject({ trust: 'dkim-failed', reason: 'No DKIM signature' });
  });

  it('reports a missing key separately from a bad signature', async () => {
    expect((await read(email(), dns())).trust).toBe('key-unavailable');
    expect((await read(email(), async () => { throw new Error('offline'); })).trust).toBe('key-unavailable');
  });

  it('treats an empty p= tag as revoked', async () => {
    const entry = await read(email(), async () => ['v=DKIM1; p=']);
    expect(entry).toMatchObject({ trust: 'dkim-failed', reason: 'DKIM key was revoked' });
  });
});

describe('verification proof', () => {
  const tag = (raw: string, name: string) =>
    raw.match(new RegExp(`\\b${name}=([^;\\r]*)`))![1];

  it('exposes the values behind a passing signature', async () => {
    const raw = email();
    const [check] = (await read(raw)).checks;
    expect(check).toMatchObject({
      keyName: 'test._domainkey.acme.example',
      publicKey: parseTags(acme.dnsRecord).p,
      keyBits: 2048,
      signature: raw.match(/\bb=([A-Za-z0-9+/=]+)/)![1],
      signatureValid: true,
      signedBodyHash: tag(raw, 'bh')
    });
    expect(check.bodyHash).toBe(check.signedBodyHash);
    expect(check.signedDataHash).toMatch(/^[A-Za-z0-9+/]{43}=$/);
  });

  it('shows a changed body against an intact signature', async () => {
    const [check] = (await read(email().replace('Hello forum', 'Hello evil'))).checks;
    expect(check.status).toBe('fail');
    expect(check.bodyHash).not.toBe(check.signedBodyHash);
    expect(check.signatureValid).toBe(true);
  });

  it('shows a changed header as a signature mismatch', async () => {
    const [check] = (await read(email().replace('Subject: statement', 'Subject: changed'))).checks;
    expect(check.bodyHash).toBe(check.signedBodyHash);
    expect(check.signatureValid).toBe(false);
  });

  it('reports a changed body as a failure even when the key is gone', async () => {
    const [check] = (await read(email().replace('Hello forum', 'Hello evil'), dns())).checks;
    expect(check.status).toBe('fail');
    expect(check.signatureValid).toBeUndefined();
  });
});

describe('sender binding', () => {
  it('rejects a signature from a domain unrelated to From', async () => {
    const entry = await read(email({}, other));
    expect(entry).toMatchObject({ trust: 'domain-mismatch', reason: 'Signed by other.example, but sent from acme.example' });
  });

  it('accepts a subdomain of the signing domain', async () => {
    const entry = await read(email({ from: 'ada@mail.acme.example' }));
    expect(entry.trust).toBe('verified');
    expect(entry.identity).toBe('mail.acme.example');
  });

  it('does not accept a look-alike domain', async () => {
    const entry = await read(email({ from: 'ada@notacme.example' }));
    expect(entry.trust).toBe('domain-mismatch');
  });

  it('rejects a statement claiming another domain', async () => {
    const entry = await read(email({ text: statementFor('victim.example') }));
    expect(entry).toMatchObject({ trust: 'domain-mismatch', reason: 'Statement claims victim.example, but was signed for acme.example' });
  });

  it('uses the mailbox as identity on shared domains', async () => {
    const gmail = createSigner('gmail.com');
    const raw = signedEmail(gmail, { from: 'Ada <ada@gmail.com>', text: statementFor('gmail.com') });
    const entry = await read(raw, dns(gmail));
    expect(entry).toMatchObject({ trust: 'verified', identity: 'ada@gmail.com', sharedDomain: true });
  });

  it('lets a representative publish for their organisation from a shared domain', async () => {
    const gmail = createSigner('gmail.com');
    const represents = (from: string) => (from === 'ada@gmail.com' ? ['acme.example'] : []);
    const raw = signedEmail(gmail, { from: 'Ada <ada@gmail.com>', text: statement });
    const entry = await readEmail('emails/x.eml', binaryToBytes(raw), dns(gmail), represents);
    expect(entry).toMatchObject({ trust: 'verified', identity: 'acme.example', representing: 'acme.example', from: 'ada@gmail.com' });

    const stranger = signedEmail(gmail, { from: 'Eve <eve@gmail.com>', text: statement });
    expect((await readEmail('emails/y.eml', binaryToBytes(stranger), dns(gmail), represents)).trust).toBe('domain-mismatch');
  });

  it('accepts the forum address among other recipients in To, in any case', async () => {
    const raw = email({ to: `someone@acme.example, ${FORUM_ADDRESS.toUpperCase()}` });
    expect((await read(raw)).trust).toBe('verified');
  });

  it('rejects the forum address in Cc', async () => {
    const raw = email({ to: 'someone@acme.example', cc: FORUM_ADDRESS, signedHeaders: 'from:date:subject:to:cc:content-type' });
    expect((await read(raw)).trust).toBe('wrong-recipient');
  });

  it('rejects a statement replayed from another recipient', async () => {
    const entry = await read(email({ to: 'other-list@acme.example' }));
    expect(entry.trust).toBe('wrong-recipient');
  });

  it('rejects a To header that is not signed', async () => {
    const entry = await read(email({ signedHeaders: 'from:date:subject:content-type' }));
    expect(entry.trust).toBe('wrong-recipient');
  });

  it('is not fooled by an address in the display name', async () => {
    const entry = await read(email({ from: '"boss@victim.example" <ada@acme.example>' }));
    expect(entry.from).toBe('ada@acme.example');
  });

  it('rejects several From addresses', async () => {
    const entry = await read(email({ from: 'ada@acme.example, bob@acme.example' }));
    expect(entry.reason).toBe('From header does not contain a single address');
  });
});

describe('body extraction', () => {
  const longLine = 'word '.repeat(30).trim();
  const poll = buildStatement({
    domain: 'acme.example', author: 'Ada', time,
    content: buildPollContent({ poll: longLine, options: ['Yes', 'No'], deadline: undefined })
  });

  it('parses a typed statement', async () => {
    const entry = await read(email({ text: poll }));
    expect(entry.action).toMatchObject({ kind: 'poll', poll: { poll: longLine, options: ['Yes', 'No'] } });
  });

  it('undoes hard wrapping and NBSP from mail clients', async () => {
    const wrapped = poll.replace(/( {4}Poll: (?:word ){12})/, '$1\n').replace(/^ {4}/gm, '    ');
    expect(extractStatement(wrapped + '\n\n-- \nAda, CEO')).toBe(poll);
  });

  it('decodes quoted-printable and base64 single-part mail', async () => {
    const encoded = statement.replace(/\n/g, '\r\n').replace('Hello forum', 'Hello =\r\nforum');
    const qp = await read(email({
      rawContentHeaders: 'Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable',
      signedHeaders: 'from:date:subject:to:content-type:content-transfer-encoding',
      rawBody: encoded
    }));
    expect(qp).toMatchObject({ trust: 'verified', text: statement });

    const b64 = await read(email({
      rawContentHeaders: 'Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64',
      signedHeaders: 'from:date:subject:to:content-type:content-transfer-encoding',
      rawBody: Buffer.from(statement).toString('base64') + '\r\n'
    }));
    expect(b64).toMatchObject({ trust: 'verified', text: statement });
  });

  it('ignores an unsigned Content-Type that rewrites the body layout', async () => {
    const decoy = statementFor('acme.example', 'Decoy');
    const boundary = 'injected';
    const raw = email({
      signedHeaders: 'from:date:subject:to',
      rawContentHeaders: 'X-Placeholder: 1',
      rawBody: `Real text\r\n--${boundary}\r\nContent-Type: text/plain\r\n\r\n${decoy.replace(/\n/g, '\r\n')}\r\n--${boundary}--\r\n`
    });
    const attacked = raw.replace('X-Placeholder: 1', `Content-Type: multipart/mixed; boundary="${boundary}"`);
    const entry = await read(attacked);
    expect(entry).toMatchObject({ trust: 'invalid-statement' });
  });

  it('flags a body that is not a statement', async () => {
    expect((await read(email({ text: 'Just a note' }))).trust).toBe('invalid-statement');
  });

  it('flags an unsupported protocol version', async () => {
    const entry = await read(email({ text: statement.replace('version: 5.3', 'version: 4') }));
    expect(entry.trust).toBe('invalid-statement');
  });
});

describe('publishing', () => {
  const publish = (raw: string) => toPublicEmail(binaryToBytes(raw), [FORUM_ADDRESS]);

  it('removes unsigned headers and keeps the signature valid', async () => {
    const published = publish(email())!;
    const raw = bytesToBinary(published);
    expect(raw).not.toContain('secret@inbox.example');
    expect(raw).not.toContain('Received:');
    expect((await read(raw)).trust).toBe('verified');
  });

  it('accepts any of the forum addresses', () => {
    const alias = 'statements@forum.example';
    expect(toPublicEmail(binaryToBytes(email({ to: alias })), [FORUM_ADDRESS, alias])).not.toBeNull();
    expect(publish(email({ to: alias }))).toBeNull();
  });

  it('keeps statements sent to other addresses private', () => {
    expect(publish(email({ to: 'someone@forum.example' }))).toBeNull();
    expect(publish(email({ to: `"${FORUM_ADDRESS}" <someone@forum.example>` }))).toBeNull();
    expect(publish(email({ to: 'someone@forum.example', cc: FORUM_ADDRESS, signedHeaders: 'from:date:subject:to:cc:content-type' }))).toBeNull();
  });

  it('keeps ordinary mail private', () => {
    expect(publish(email({ text: 'Your account balance is 100' }))).toBeNull();
  });

  it('keeps mail private that only quotes a statement', () => {
    expect(publish(email({ text: `Please see below\n\n> ${statement}` }))).toBeNull();
  });

  it('keeps unsigned statements private', () => {
    expect(publish(`From: ada@acme.example\r\n\r\n${statement}`)).toBeNull();
  });

  it('does not change the body', () => {
    const raw = email();
    const published = parseMessage(bytesToBinary(publish(raw)!));
    expect(published.body).toBe(parseMessage(raw).body);
    expect(stripUnsignedHeaders(parseMessage(raw).headers)).toEqual(published.headers);
  });

  it('builds on real vote content', async () => {
    const hash = sha256(statement);
    const vote = buildStatement({ domain: 'acme.example', author: 'Ada', time, content: buildVoteContent({ pollHash: hash, poll: 'Q', vote: 'Yes' }) });
    expect(publish(email({ text: vote }))).not.toBeNull();
  });
});
