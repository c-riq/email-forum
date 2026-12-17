import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handler, loadSenders, publishPdfs, upload } from './index';

// vi.mock is hoisted above the imports, so index.ts gets this client.
const send = vi.hoisted(() => vi.fn());
vi.mock('@aws-sdk/client-s3', async importOriginal => ({
  ...(await importOriginal<typeof import('@aws-sdk/client-s3')>()),
  S3Client: class { send = send; }
}));

const pdf = Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\n%%EOF\n');
const name = (bytes: Buffer) => `${createHash('sha256').update(bytes).digest('base64url')}.pdf`;
const request = (body: Buffer, isBase64Encoded = true) =>
  ({ body: body.toString(isBase64Encoded ? 'base64' : 'utf8'), isBase64Encoded }) as Parameters<typeof upload>[0];
const commands = () => send.mock.calls.map(([command]) => ({ type: command.constructor.name, ...command.input }));

beforeEach(() => {
  send.mockReset();
  process.env.STAGING_BUCKET = 'staging';
  process.env.PUBLIC_BUCKET = 'public';
});

describe('upload', () => {
  it('stages a PDF under the hash of its bytes', async () => {
    const result = await upload(request(pdf));
    expect(result).toMatchObject({ statusCode: 200, body: JSON.stringify({ name: name(pdf) }) });
    expect(commands()).toEqual([expect.objectContaining({ type: 'PutObjectCommand', Bucket: 'staging', Key: name(pdf) })]);
  });

  it('refuses anything but a PDF', async () => {
    expect(await upload(request(Buffer.from('<html></html>')))).toMatchObject({ statusCode: 415 });
    expect(await upload(request(pdf, false))).toMatchObject({ statusCode: 400 });
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses PDFs over the limit', async () => {
    const large = Buffer.concat([pdf, Buffer.alloc(4 * 1024 * 1024)]);
    expect(await upload(request(large))).toMatchObject({ statusCode: 413 });
    expect(send).not.toHaveBeenCalled();
  });
});

describe('publishing listed PDFs', () => {
  const staged = (bytes: Buffer) => ({ Body: { transformToByteArray: async () => new Uint8Array(bytes) } });

  it('moves a staged PDF to the public bucket, to be downloaded rather than opened', async () => {
    send.mockResolvedValueOnce(staged(pdf));
    await publishPdfs([name(pdf)]);
    expect(commands()).toEqual([
      expect.objectContaining({ type: 'GetObjectCommand', Bucket: 'staging', Key: name(pdf) }),
      expect.objectContaining({
        type: 'PutObjectCommand', Bucket: 'public', Key: `attachments/${name(pdf)}`,
        ContentType: 'application/pdf', ContentDisposition: `attachment; filename="${name(pdf)}"`
      }),
      expect.objectContaining({ type: 'DeleteObjectCommand', Bucket: 'staging', Key: name(pdf) })
    ]);
  });

  it('publishes nothing whose content does not match its name', async () => {
    send.mockResolvedValueOnce(staged(Buffer.from('%PDF-1.7\nchanged\n')));
    await publishPdfs([name(pdf)]);
    expect(commands().map(command => command.type)).toEqual(['GetObjectCommand']);
  });

  it('skips PDFs that were never uploaded', async () => {
    send.mockRejectedValueOnce(new Error('NoSuchKey'));
    await publishPdfs([name(pdf)]);
    expect(commands().map(command => command.type)).toEqual(['GetObjectCommand']);
  });
});

describe('allowed senders', () => {
  const registry = [
    { name: 'A', domains: [{ domain: 'a.example', confidence: 0.99 }] },
    { name: 'B', domains: [{ domain: 'b.example', confidence: 0.99 }], representatives: [{ email: 'Rep@gmail.com' }] },
    { name: 'C', domains: [{ domain: 'c.example', confidence: 0.9 }], representatives: [{ email: 'other@gmail.com' }] }
  ];
  const stored = { Body: { transformToString: async () => JSON.stringify(registry) } };

  // B names a representative, so it publishes through them alone. C has no known domain.
  it('come from the registry deployed with the forum, and are reloaded after a minute', async () => {
    send.mockResolvedValue(stored);
    const allowed = await loadSenders(1_000_000);
    expect([...allowed.domains]).toEqual(['a.example']);
    expect([...allowed.representatives]).toEqual(['rep@gmail.com']);
    expect(commands()).toEqual([expect.objectContaining({ type: 'GetObjectCommand', Bucket: 'public', Key: 'forum/registry.json' })]);

    await loadSenders(1_030_000);
    expect(send).toHaveBeenCalledTimes(1);
    await loadSenders(1_070_000);
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe('webhook key', () => {
  const call = (authorization?: string) =>
    handler({ headers: authorization ? { authorization } : {}, body: '{}', requestContext: {} } as Parameters<typeof handler>[0]);

  it('accepts only the instance key, and nothing while none is set', async () => {
    delete process.env.API_KEY;
    expect(await call('Bearer ')).toMatchObject({ statusCode: 401 });
    process.env.API_KEY = 'instance-key';
    process.env.S3_BUCKET = 'private';
    expect(await call('Bearer other-key')).toMatchObject({ statusCode: 401 });
    expect(send).not.toHaveBeenCalled();
    expect(await call('Bearer instance-key')).toMatchObject({ statusCode: 200 });
  });
});
