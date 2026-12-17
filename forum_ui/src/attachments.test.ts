import { buildStatement, parseStatement } from 'stated-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractStatement, statementPdfs } from '@email-forum/mail';
import { buildEmailBody } from './actions';
import { fetchPdf, isPdf, pdfName, savePdf, uploadPdf } from './attachments';

const time = new Date('2026-11-01T10:00:00Z');
const pdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj << >> endobj\n%%EOF\n');
const other = new TextEncoder().encode('%PDF-1.7\nanother file\n%%EOF\n');
const html = new TextEncoder().encode('<html>not a pdf</html>');

const response = (status: number, body: Uint8Array | string | object) => new Response(
  body instanceof Uint8Array ? (body as Uint8Array<ArrayBuffer>) : typeof body === 'string' ? body : JSON.stringify(body),
  { status }
);

afterEach(() => vi.unstubAllGlobals());

describe('statements list PDFs by hash', () => {
  it('the composer lists them, and the forum and webhook read them back', () => {
    const names = [pdfName(pdf), pdfName(other)];
    const body = buildEmailBody({ name: 'Ada', organisation: { name: 'Acme', domain: 'acme.example' } },
      'statement', { message: 'See the draft' }, time, names);
    const statement = extractStatement(body)!;
    expect(statement).toContain(`Attachments: ${names.join(', ')}\n`);
    expect(parseStatement({ statement }).attachments).toEqual(names);
    expect(statementPdfs(statement)).toEqual(names);
  });

  it('the webhook ignores other names and indented content', () => {
    const content = `Attachments: ${pdfName(pdf)}`;
    const statement = buildStatement({ domain: 'acme.example', author: 'Acme', time, content, attachments: ['abc.docx'] });
    expect(statementPdfs(statement)).toEqual([]);
  });

  it('recognises PDFs by their first bytes', () => {
    expect(isPdf(pdf)).toBe(true);
    expect(isPdf(html)).toBe(false);
    expect(isPdf(new Uint8Array())).toBe(false);
  });
});

describe('uploads', () => {
  it('succeeds when the service stores the file under the same hash', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(200, { name: pdfName(pdf) })));
    await expect(uploadPdf(pdfName(pdf), new Blob([pdf]))).resolves.toBeUndefined();
  });

  it('fails on another hash, and can be tried again', async () => {
    const fetch = vi.fn(async () => response(200, { name: 'something-else.pdf' }));
    vi.stubGlobal('fetch', fetch);
    await expect(uploadPdf(pdfName(other), new Blob([other]))).rejects.toThrow(/another hash/);
    await expect(uploadPdf(pdfName(other), new Blob([other]))).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('reports the service error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(415, { error: 'Not a PDF' })));
    await expect(uploadPdf(pdfName(html), new Blob([html]))).rejects.toThrow('Not a PDF');
  });
});

describe('downloads are checked against the statement', () => {
  it('returns a PDF that matches its hash, ready to save', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(200, pdf)));
    const bytes = await fetchPdf(pdfName(pdf));
    expect(bytes).toEqual(pdf);

    const link = { click: vi.fn() };
    vi.stubGlobal('document', { createElement: () => link });
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:x', revokeObjectURL: vi.fn() });
    savePdf(pdfName(pdf), bytes);
    expect(link).toMatchObject({ href: 'blob:x', download: pdfName(pdf) });
    expect(link.click).toHaveBeenCalled();
  });

  it('refuses a file that does not match', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(200, other)));
    await expect(fetchPdf(pdfName(pdf))).rejects.toThrow(/does not match/);
  });

  it('says when the file was never published', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(404, 'Not found')));
    await expect(fetchPdf(pdfName(pdf))).rejects.toThrow(/Not published/);
  });
});
