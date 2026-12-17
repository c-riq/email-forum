import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { APIGatewayProxyEvent, APIGatewayProxyEventV2, APIGatewayProxyResult, APIGatewayProxyResultV2 } from 'aws-lambda';
import { createHash } from 'crypto';
import { promises as dns } from 'dns';
import {
  MAX_PDF_BYTES,
  allowedSenders,
  bytesToBinary,
  extractPlainText,
  extractStatement,
  isPdf,
  parseMessage,
  selectSignedHeaders,
  statementPdfs,
  toPublicEmail,
  verifySender
} from '@email-forum/mail';
import type { SenderEntity, TxtResolver } from '@email-forum/mail';

const s3Client = new S3Client({});

interface EmailData {
  timestamp: string;
  body: any;
  headers: Record<string, string | undefined>;
  queryStringParameters: Record<string, string | undefined> | null;
  requestContext: {
    requestId: string;
    sourceIp: string;
  };
}

// The instance's registry, deployed with the forum UI, decides who may publish,
// so the webhook and the forum always accept the same senders. Representatives
// may send from any mailbox, such as gmail.com, where DKIM proves the address.
const REGISTRY_KEY = 'forum/registry.json';
const REGISTRY_TTL_MS = 60_000;
let senders: { loadedAt: number; allowed: ReturnType<typeof allowedSenders> } | undefined;

export async function loadSenders(now = Date.now()) {
  if (senders && now - senders.loadedAt < REGISTRY_TTL_MS) return senders.allowed;
  const object = await s3Client.send(new GetObjectCommand({ Bucket: process.env.PUBLIC_BUCKET, Key: REGISTRY_KEY }));
  const registry: SenderEntity[] = JSON.parse(await object.Body!.transformToString());
  senders = { loadedAt: now, allowed: allowedSenders(registry) };
  return senders.allowed;
}

// Published files never change, since each key is the hash of its content.
const IMMUTABLE = 'public, max-age=31536000, immutable';
const pdfName = (bytes: Uint8Array) => `${createHash('sha256').update(bytes).digest('base64url')}.pdf`;

const resolveTxt: TxtResolver = async name =>
  (await dns.resolveTxt(name)).map(chunks => chunks.join(''));

function decodeRawEmail(value: unknown): Buffer | null {
  if (typeof value === 'string') return Buffer.from(value, 'base64url');
  if (Array.isArray(value)) return Buffer.from(value);
  return null;
}

// Statement mails are copied to the public bucket only if DKIM verifies the
// public copy, the way the forum will, and the signing domain is on the
// allow-list. The private copy is already stored at this point, so a failure
// here must not fail the webhook.
async function publishStatementEmail(rawEmail: unknown): Promise<void> {
  const publicBucket = process.env.PUBLIC_BUCKET;
  const forumAddresses = (process.env.FORUM_ADDRESSES ?? '').split(',').map(address => address.trim()).filter(Boolean);
  const raw = decodeRawEmail(rawEmail);
  if (!publicBucket || forumAddresses.length === 0 || !raw) return;

  try {
    const publicEmail = toPublicEmail(raw, forumAddresses);
    if (!publicEmail) return;

    const { check, from, failure, reason } = await verifySender(bytesToBinary(publicEmail), resolveTxt);
    if (failure) {
      console.log(`Not published: ${failure}, ${reason}`);
      return;
    }
    const allowed = await loadSenders();
    if (!allowed.domains.has(check!.domain) && !allowed.representatives.has(from!.toLowerCase())) {
      console.log(`Not published: ${check!.domain} is not on the allow-list and the sender is no representative`);
      return;
    }

    const hash = createHash('sha256').update(publicEmail).digest('base64url');
    await s3Client.send(
      new PutObjectCommand({
        Bucket: publicBucket,
        Key: `emails/${hash}.eml`,
        Body: publicEmail,
        ContentType: 'text/plain',
        CacheControl: IMMUTABLE
      })
    );

    const { headers, body } = parseMessage(bytesToBinary(publicEmail));
    const text = extractPlainText(selectSignedHeaders(headers, check!.signedHeaders), body);
    const statement = text === null ? null : extractStatement(text);
    if (statement) await publishPdfs(statementPdfs(statement));
  } catch (error) {
    console.error('Error publishing email:', error);
  }
}

// Moves the uploaded PDFs a published statement lists from the private staging
// bucket to the public one. A PDF published before is no longer staged.
export async function publishPdfs(names: string[]): Promise<void> {
  const staging = process.env.STAGING_BUCKET;
  if (!staging) return;
  for (const name of names) {
    let bytes: Uint8Array;
    try {
      const staged = await s3Client.send(new GetObjectCommand({ Bucket: staging, Key: name }));
      bytes = await staged.Body!.transformToByteArray();
    } catch {
      console.log(`Attachment not staged: ${name}`);
      continue;
    }
    if (pdfName(bytes) !== name || !isPdf(bytes)) {
      console.log(`Attachment not published: ${name} does not match its content`);
      continue;
    }
    await s3Client.send(new PutObjectCommand({
      Bucket: process.env.PUBLIC_BUCKET,
      Key: `attachments/${name}`,
      Body: bytes,
      ContentType: 'application/pdf',
      ContentDisposition: `attachment; filename="${name}"`,
      CacheControl: IMMUTABLE
    }));
    await s3Client.send(new DeleteObjectCommand({ Bucket: staging, Key: name }));
  }
}

export async function handler(
  event: APIGatewayProxyEvent
): Promise<APIGatewayProxyResult> {
  try {
    // Each instance has its own key, generated by Terraform: `terraform output -raw api_key`.
    const apiKey = process.env.API_KEY;
    const authHeader = event.headers?.authorization || '';
    if (!apiKey || authHeader !== `Bearer ${apiKey}`) {
      return {
        statusCode: 401,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        },
        body: JSON.stringify({
          error: 'Unauthorized',
          message: 'Invalid or missing API key'
        })
      };
    }

    const bucketName = process.env.S3_BUCKET;
    if (!bucketName) {
      throw new Error('S3_BUCKET environment variable not set');
    }

    let body = event.body || '';
    if (event.isBase64Encoded) {
      body = Buffer.from(body, 'base64').toString('utf-8');
    }

    let parsedBody: any = body;
    if (typeof body === 'string') {
      try {
        parsedBody = JSON.parse(body);
      } catch {
        // Keep as string if not JSON
      }
    }

    const timestamp = new Date().toISOString();
    const fileName = `emails/${timestamp.replace(/:/g, '-')}.json`;

    const { authorization, ...headers } = event.headers || {};

    const emailData: EmailData = {
      timestamp,
      body: parsedBody,
      headers,
      queryStringParameters: event.queryStringParameters || null,
      requestContext: {
        requestId: event.requestContext?.requestId || '',
        sourceIp: (event.requestContext as any)?.http?.sourceIp || event.requestContext?.identity?.sourceIp || ''
      }
    };

    await s3Client.send(
      new PutObjectCommand({
        Bucket: bucketName,
        Key: fileName,
        Body: JSON.stringify(emailData, null, 2),
        ContentType: 'application/json'
      })
    );

    await publishStatementEmail(parsedBody?.raw_email_base64url);

    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      },
      body: JSON.stringify({
        message: 'Email data received successfully',
        s3_key: fileName,
        timestamp
      })
    };
  } catch (error) {
    console.error('Error:', error);
    return {
      statusCode: 500,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      },
      body: JSON.stringify({
        error: 'Internal server error',
        message: error instanceof Error ? error.message : 'Unknown error'
      })
    };
  }
}
const reply = (statusCode: number, body: object): APIGatewayProxyResultV2 => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});

// Anyone may upload a PDF. It goes to the private staging bucket under the hash
// of its bytes, computed here, and is published only once a statement from an
// allow-listed sender lists that hash. Unlisted uploads expire there.
export async function upload(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  // API Gateway hands binary bodies over in base64.
  if (!event.isBase64Encoded || !event.body) return reply(400, { error: 'Send the PDF as the request body' });
  const bytes = Buffer.from(event.body, 'base64');
  if (bytes.length > MAX_PDF_BYTES) return reply(413, { error: 'The PDF is too large' });
  if (!isPdf(bytes)) return reply(415, { error: 'Not a PDF' });

  const name = pdfName(bytes);
  try {
    await s3Client.send(new PutObjectCommand({
      Bucket: process.env.STAGING_BUCKET,
      Key: name,
      Body: bytes,
      ContentType: 'application/pdf'
    }));
  } catch (error) {
    console.error('Error staging upload:', error);
    return reply(500, { error: 'The upload could not be stored' });
  }
  return reply(200, { name });
}
