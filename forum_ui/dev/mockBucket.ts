import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  buildPollContent,
  buildResponseContent,
  buildStatement,
  buildVoteContent,
  sha256
} from 'stated-protocol';
import { binaryToBytes, isPdf } from '@email-forum/mail';
import { pdfName } from '../src/attachments';
import { setInstance } from '../src/instance';
import { knownDomains, REGISTRY } from '../src/registry';
import { readInstance } from './instance';
import { createSigner, signedEmail } from './testEmail';
import type { Signer } from './testEmail';

// The sample emails below are addressed to, and signed for, the instance being served.
const { forum, registry } = readInstance();
setInstance(forum, registry);

// Stands in for the public bucket and DoH in `npm run dev:mock`.
const acme = createSigner('acme.example');
const gmail = createSigner('gmail.com');
// Mock keys for registry domains, so the views have content. The mock DNS below
// serves these, and nothing here leaves `npm run dev:mock`.
const northland = createSigner('mfa.northland.example');
const southland = createSigner('mfa.southland.example');
const peace = createSigner('peace-network.example');
const signers = [acme, gmail, northland, southland, peace];

const day = (n: number) => new Date(Date.now() + n * 86400000);

// The Author is the registry name of the domain's owner, and the person signs
// as its representative. Unlisted domains have no registry name.
const organisation = (domain: string) =>
  REGISTRY.find(entity => knownDomains(entity).some(known => known.domain === domain))?.name ?? domain;

function post(signer: Signer, from: string, person: string, content: string, age: number, tags?: string[], domain = from.split('@')[1], attachments?: string[]) {
  const statement = buildStatement({ domain, author: organisation(domain), representative: person, time: day(-age), content, tags, attachments });
  const raw = signedEmail(signer, { from: `${person} <${from}>`, text: statement, date: day(-age) });
  return { statement, raw };
}

// A one-page PDF, enough for viewers to open.
const draftPdf = new TextEncoder().encode([
  '%PDF-1.4',
  '1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj',
  '2 0 obj <</Type /Pages /Kids [3 0 R] /Count 1>> endobj',
  '3 0 obj <</Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources <</Font <</F1 5 0 R>>>>>> endobj',
  '4 0 obj <</Length 50>> stream',
  'BT /F1 18 Tf 20 70 Td (Draft declaration v3) Tj ET',
  'endstream endobj',
  '5 0 obj <</Type /Font /Subtype /Type1 /BaseFont /Helvetica>> endobj',
  'trailer <</Root 1 0 R>>',
  '%%EOF',
  ''
].join('\n'));
// Published attachments by name. The mock has no webhook, so uploads publish at once.
const attachments = new Map([[pdfName(draftPdf), draftPdf]]);

const poll = post(northland, 'mission@mfa.northland.example', 'Anna Berger', buildPollContent({
  poll: 'Should the working group publish the joint declaration before the review conference?',
  options: ['Yes', 'No', 'Postpone'],
  deadline: day(7),
  scopeDescription: 'States parties and associated NGOs'
}), 5, ['Joint declaration']);
const question = 'Should the working group publish the joint declaration before the review conference?';
const vote = (signer: Signer, from: string, author: string, choice: string, age: number) =>
  post(signer, from, author, buildVoteContent({ pollHash: sha256(poll.statement), poll: question, vote: choice }), age);
const message = post(peace, 'secretariat@peace-network.example', 'Maria Lopez', 'We can host the next coordination call on Thursday.\nAgenda to follow.', 3, ['Coordination calls']);
const reply = post(southland, 'mission@mfa.southland.example', 'Thandi Nkosi', buildResponseContent({ hash: sha256(message.statement), response: 'Thursday works, please include the review timeline.' }), 2);
const tampered = post(southland, 'mission@mfa.southland.example', 'Thandi Nkosi', 'Southland votes against everything.', 1);
const forged = post(acme, 'mission@mfa.southland.example', 'Thandi Nkosi', 'This one is signed by the wrong domain.', 1);

// The forum drops everything not verified and signed by a registry domain:
// the unlisted senders, the tampered and the forged email below.
const emails: string[] = [
  poll.raw,
  vote(northland, 'mission@mfa.northland.example', 'Anna Berger', 'Yes', 4).raw,
  vote(southland, 'mission@mfa.southland.example', 'Thandi Nkosi', 'Yes', 2).raw,
  vote(peace, 'secretariat@peace-network.example', 'Maria Lopez', 'Postpone', 1).raw,
  vote(acme, 'ada@acme.example', 'Acme Corp', 'No', 4).raw,
  vote(gmail, 'sam.field@gmail.com', 'Sam Field', 'No', 2).raw,
  message.raw,
  reply.raw,
  // A registered representative, publishing for their organisation from gmail.com.
  post(gmail, 'robin.example@gmail.com', 'Robin Example', 'Example Coordination will publish the meeting notes here.', 1, ['Coordination calls'], 'coordination.example').raw,
  post(northland, 'mission@mfa.northland.example', 'Anna Berger', 'Draft declaration v3 is circulated. We can discuss it on the next call.', 2, ['Joint declaration', 'Coordination calls'],
    'mfa.northland.example', [pdfName(draftPdf)]).raw,
  tampered.raw.replace('votes against everything', 'votes for everything'),
  forged.raw
];

const key = (index: number) => `emails/${index}.eml`;

export async function handleMockBucket(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url!, 'http://mock');

  if (url.pathname === '/dns') {
    const signer = signers.find(s => url.searchParams.get('name') === `${s.selector}._domainkey.${s.domain}`);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ Answer: signer ? [{ type: 16, data: signer.dnsRecord }] : [] }));
  } else if (url.pathname === '/upload' && req.method === 'POST') {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const bytes = new Uint8Array(Buffer.concat(chunks));
    res.setHeader('content-type', 'application/json');
    if (!isPdf(bytes)) {
      res.statusCode = 415;
      res.end(JSON.stringify({ error: 'Not a PDF' }));
    } else {
      attachments.set(pdfName(bytes), bytes);
      res.end(JSON.stringify({ name: pdfName(bytes) }));
    }
  } else if (url.pathname.startsWith('/attachments/')) {
    const file = attachments.get(url.pathname.slice('/attachments/'.length));
    res.statusCode = file ? 200 : 404;
    res.end(file ? Buffer.from(file) : 'Not found');
  } else if (url.pathname === '/' && url.searchParams.has('list-type')) {
    res.setHeader('content-type', 'application/xml');
    res.end(`<ListBucketResult>${emails.map((_, i) => `<Contents><Key>${key(i)}</Key></Contents>`).join('')}</ListBucketResult>`);
  } else {
    const email = emails[Number(url.pathname.match(/(\d+)\.eml$/)?.[1])];
    res.statusCode = email ? 200 : 404;
    res.end(email ? Buffer.from(binaryToBytes(email)) : 'Not found');
  }
}
