# How a statement is read from an email

The forum, the webhook and the scripts read a statement out of an email with the same code, `packages/mail/src/mail.ts`. These rules describe that code exactly. `forum_ui/src/extraction.test.ts` checks each rule, numbered as below. Change the code, this document and the tests together.

The input is the raw email exactly as stored, one character per byte, after its DKIM signature has verified. The output is the statement text, or nothing, in which case the email is rejected as "Invalid statement".

## 1. Only signed headers are used

Only the headers covered by the verified DKIM signature are read, so an unsigned `Content-Type` or `Content-Transfer-Encoding` cannot change how the body decodes. If `Content-Type` is not signed, the body is read as `text/plain`. The body itself must be covered whole by the signature.

## 2. The first plain-text part is taken

1. A `multipart/*` body is split on its `boundary` parameter. A line counts as a boundary line when, after removing trailing spaces and tabs, it is exactly `--boundary` or, for the last one, `--boundary--`. Text before the first boundary line is ignored.
2. Parts are searched in order, depth first, at most 5 levels deep.
3. The first part whose type is `text/plain` and whose `Content-Disposition` does not start with `attachment` is used. HTML parts are never read.
4. If there is no such part, there is no statement.

## 3. The part is decoded

1. **Transfer encoding** comes from that part's `Content-Transfer-Encoding`, compared without case:
   - `quoted-printable`: spaces and tabs directly before each `CR LF` are removed first, then every soft line break (`=` directly before `CR LF`) is removed, then every `=XX` with two hex digits becomes the byte `XX`.
   - `base64`: all whitespace is removed, then the rest is decoded. Invalid base64 means no statement.
   - Anything else, or none (`7bit`, `8bit`, `binary`): the bytes are used as they are.
2. **Character set** comes from the `charset` parameter of the part's `Content-Type`, and is UTF-8 if missing. An unknown charset is read as UTF-8.

The result is the decoded plain text.

## 4. The text is normalised

1. Every `CR LF` becomes `LF`.
2. Every no-break space (U+00A0) becomes an ordinary space. Mail clients, Gmail on mobile in particular, turn leading spaces into no-break spaces, and the composer writes indentation as no-break spaces so it survives.
3. Whitespace and blank lines at the start are removed.

No other character is changed. Tabs, other Unicode spaces and line separators stay as they are.

## 5. The statement must open the text

After step 4 the text must start with exactly these 25 characters, `Stated protocol version: `, in this case and ending in one space. Otherwise there is no statement. What follows them is checked in step 10. A statement quoted further down a normal email is therefore never published.

## 6. The statement ends at the first blank line

The statement is everything before the first blank line, a line that is empty or holds only spaces and tabs. Everything after it, such as a mail signature or a quoted reply, is dropped. Spaces, tabs and line breaks at the end of the statement are removed.

## 7. Wrapped lines are joined

Mail clients wrap long lines. Every line of a statement starts with four spaces of indentation or with one of these fields:

`Stated protocol version: `, `Publishing domain: `, `Author: `, `Authorized signing representative: `, `Time: `, `Tags: `, `Superseded statement: `, `Statement content:`, `Translation xx:` (2 or 3 lowercase letters), `Attachments: `

Going through the lines in order:

1. Spaces and tabs at the end of each line are removed.
2. A line that starts with neither is a wrapped part of the line before. Its leading spaces and tabs are removed, and it is added to the line before after one space.

## 8. A line break ends the statement

Exactly one `LF` is added at the end.

## 9. Length limit

A statement longer than 3000 characters, counted as UTF-16 code units, is rejected.

## 10. Hash and format

1. The statement hash is the SHA-256 of the statement's UTF-8 bytes, written as URL-safe base64 without padding. Replies, votes and supersessions refer to statements by this hash.
2. The statement is then parsed with the Stated protocol library, `parseStatement` in [stated-protocol](https://www.npmjs.com/package/stated-protocol). A text that does not follow its format is rejected as "Invalid statement".

## Attached PDFs

PDFs are not sent by email. The composer uploads each one, and the statement lists it in its `Attachments` line as `<hash>.pdf`, where the hash is the URL-safe base64 SHA-256 of the file. Up to 5 files are allowed.

1. Anyone can upload a PDF of up to 4 MB through the forum. The upload service checks that it starts with `%PDF-`, computes the hash itself and keeps the file in a private bucket under that name.
2. When the webhook publishes a statement, it moves each PDF the statement lists from the private bucket to `attachments/<hash>.pdf` in the public one, after checking the hash again. Uploads no statement lists are deleted after 30 days.
3. The forum fetches a listed PDF only when someone downloads it, and saves it only if its SHA-256 matches the listed hash. Names that are not `<hash>.pdf` are not offered.

`forum_ui/src/attachments.test.ts` and `email_webhook/lambda/index.test.ts` check these rules.

## Example

A plain-text part as Gmail on mobile sends it, with `·` for a space, `°` for a no-break space and `↵` for a line break:

```
Stated·protocol·version:·5.3↵
Publishing·domain:·globalcoordination.org↵
Author:·GlobalCoordination.org↵
Statement·content:↵
°°°°A·long·line·the·mail·client·has↵
wrapped··↵
↵
--·↵
Sent·from·my·phone↵
```

becomes this statement:

```
Stated·protocol·version:·5.3↵
Publishing·domain:·globalcoordination.org↵
Author:·GlobalCoordination.org↵
Statement·content:↵
····A·long·line·the·mail·client·has·wrapped↵
```
