import { useEffect, useState } from 'react';
import { fetchPdf, formatSize, pdfBlob, savePdf } from './attachments';
import { Dialog } from './Dialog';

// Shows a published PDF once it matches the hash in the signed statement. Phones
// without a built-in PDF viewer, such as Chrome on Android, get the download only.
export function PdfViewer({ name, title, onClose }: { name: string; title: string; onClose: () => void }) {
  const [bytes, setBytes] = useState<Uint8Array<ArrayBuffer> | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inline = navigator.pdfViewerEnabled !== false;

  useEffect(() => {
    let current = true;
    fetchPdf(name).then(fetched => current && setBytes(fetched), (err: Error) => current && setError(err.message));
    return () => { current = false; };
  }, [name]);

  useEffect(() => {
    if (!bytes) return;
    const created = URL.createObjectURL(pdfBlob(bytes));
    setUrl(created);
    return () => URL.revokeObjectURL(created);
  }, [bytes]);

  const footer = (
    <div className="actions">
      <button type="button" onClick={onClose}>Close</button>
      <span className="spacer" />
      <button type="button" className="primary" disabled={!bytes} onClick={() => savePdf(name, bytes!)}>
        Download{bytes && ` (${formatSize(bytes.length)})`}
      </button>
    </div>
  );

  return (
    <Dialog title={title} className="pdf" onClose={onClose} footer={footer}>
      {error
        ? <p className="result bad">✗ {error}</p>
        : !bytes
          ? <p className="muted">Loading and checking the PDF…</p>
          : <>
            <p className="result good">✓ Matches the hash in the signed statement</p>
            {inline
              ? url && <iframe className="pdf-frame" src={url} title={title} />
              : <p className="muted">This browser cannot show PDFs here. Download it to open it.</p>}
          </>}
    </Dialog>
  );
}
