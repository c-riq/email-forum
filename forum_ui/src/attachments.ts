import { PDF_NAME, isPdf } from '@email-forum/mail';
import { sha256 } from 'stated-protocol';
import { BUCKET_URL, UPLOAD_URL } from './config';

export { MAX_PDF_BYTES, isPdf } from '@email-forum/mail';

export const MAX_ATTACHMENTS = 5;

export const pdfName = (bytes: Uint8Array): string => `${sha256(bytes)}.pdf`;

export const isPdfName = (name: string): boolean => PDF_NAME.test(name);

export const formatSize = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

// Uploads stay private until a signed statement lists them, so the composer
// uploads as soon as a file is chosen. Kept per page load, so a composer that
// closes and reopens still knows how its uploads went.
const uploads = new Map<string, Promise<void>>();

export function uploadPdf(name: string, file: Blob): Promise<void> {
  let upload = uploads.get(name);
  if (!upload) {
    upload = fetch(UPLOAD_URL, { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: file })
      .then(async response => {
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error ?? `Upload failed: HTTP ${response.status}`);
        if (result.name !== name) throw new Error('The upload was stored under another hash');
      });
    // A failed upload can be tried again by choosing the file again.
    upload.catch(() => uploads.delete(name));
    uploads.set(name, upload);
  }
  return upload;
}

export const uploadOf = (name: string): Promise<void> | undefined => uploads.get(name);

// Fetches a published PDF and checks it against the hash the signed statement
// lists, so the bucket need not be trusted.
export async function fetchPdf(name: string): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(`${BUCKET_URL}/attachments/${name}`);
  if (response.status === 403 || response.status === 404) throw new Error('Not published: it was not uploaded through the forum');
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (pdfName(bytes) !== name || !isPdf(bytes)) throw new Error('The file does not match the hash in the statement');
  return bytes;
}

// Checked bytes become a blob typed as PDF, which browsers only ever show in
// their PDF viewer, never as a page of this site.
export const pdfBlob = (bytes: Uint8Array<ArrayBuffer>): Blob => new Blob([bytes], { type: 'application/pdf' });

export function savePdf(name: string, bytes: Uint8Array<ArrayBuffer>) {
  const url = URL.createObjectURL(pdfBlob(bytes));
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
