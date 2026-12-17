// Attachments are uploaded through the forum, not sent by email. A statement
// lists each one by the URL-safe base64 SHA-256 of its bytes and an extension,
// and the forum takes PDFs only, for now.
export const PDF_NAME = /^[A-Za-z0-9_-]{43}\.pdf$/;

// Each upload goes through Lambda, whose 6 MB request limit must hold it in base64.
export const MAX_PDF_BYTES = 4 * 1024 * 1024;

export const isPdf = (bytes: Uint8Array): boolean =>
  [...'%PDF-'].every((char, index) => bytes[index] === char.charCodeAt(0));

// The PDFs a statement lists. Content lines are indented, so only the field
// itself can start a line with "Attachments: ".
export function statementPdfs(statement: string): string[] {
  const line = statement.match(/^Attachments: (.*)$/m);
  return line ? line[1].split(', ').filter(name => PDF_NAME.test(name)) : [];
}
