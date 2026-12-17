import * as dns from 'dns';
import * as fs from 'fs';
import { bytesToBinary, verifySender } from '@email-forum/mail';
import type { DkimCheck, SenderVerification, TxtResolver } from '@email-forum/mail';

interface EmailData {
  timestamp: string;
  body: {
    from?: string;
    to?: string;
    subject?: string;
    date?: string;
    authentication?: {
      results?: string;
    };
    raw_email_base64url?: string | number[];
  };
}

export const resolveTxt: TxtResolver = async name => {
  const records = await dns.promises.resolveTxt(name);
  return records.map(chunks => chunks.join(''));
};

// Early webhook versions stored the raw email as an array of bytes.
export function decodeRawEmail(value: string | number[] | undefined): Buffer | null {
  if (typeof value === 'string') return Buffer.from(value, 'base64url');
  if (Array.isArray(value)) return Buffer.from(value);
  return null;
}

export function verifyRawEmail(rawEmail: Buffer): Promise<SenderVerification> {
  return verifySender(bytesToBinary(rawEmail), resolveTxt);
}

function printCheck(check: DkimCheck, index: number) {
  const yesNo = (value: boolean) => (value ? '[YES]' : '[NO]');

  console.log(`Signature ${index + 1}: ${check.domain} (${check.algorithm}, selector ${check.selector})`);
  console.log(`   Signed headers: ${check.signedHeaders.join(', ')}`);
  if (check.bodyHash) {
    console.log(`   Body hash computed: ${check.bodyHash}`);
    console.log(`   Body hash signed:   ${check.signedBodyHash}`);
    console.log(`   Body hash match: ${yesNo(check.bodyHash === check.signedBodyHash)}`);
  }
  if (check.signedDataHash) console.log(`   Signed headers hash: ${check.signedDataHash}`);
  if (check.publicKey) {
    console.log(`   Public key (${check.keyBits ?? 'unknown'} bit) from ${check.keyName}:`);
    console.log(`      ${check.publicKey}`);
  }
  if (check.signature) console.log(`   Signature: ${check.signature}`);
  if (check.signatureValid !== undefined) console.log(`   Signature match: ${yesNo(check.signatureValid)}`);
  console.log(`   Result: ${check.status === 'pass' ? '[PASS]' : `[FAIL] ${check.detail}`}`);
  console.log();
}

async function validateEmail(emailData: EmailData): Promise<boolean> {
  console.log('='.repeat(70));
  console.log('DKIM VALIDATION REPORT');
  console.log('='.repeat(70));
  console.log();

  const body = emailData.body;

  console.log('Email Details:');
  console.log(`   From: ${body.from}`);
  console.log(`   To: ${body.to}`);
  console.log(`   Subject: ${body.subject}`);
  console.log(`   Date: ${body.date}`);
  console.log();

  const rawEmail = decodeRawEmail(body.raw_email_base64url);
  if (!rawEmail) {
    console.log('[FAIL] No raw email stored, the signature cannot be verified');
    console.log('='.repeat(70));
    return false;
  }

  const { checks, from, check, reason } = await verifyRawEmail(rawEmail);
  checks.forEach(printCheck);

  if (body.authentication?.results) {
    const results = body.authentication.results.match(/(?:dkim|spf|dmarc)=\w+/g) || [];
    console.log(`Gmail Authentication-Results (not relied on): ${results.join(' ')}`);
    console.log();
  }

  if (check) {
    console.log(`[SUCCESS] DKIM signature verified: ${check.domain} signed this email from ${from}`);
  } else {
    console.log(`[FAIL] ${reason}`);
  }
  console.log('='.repeat(70));

  return check !== undefined;
}

async function main() {
  const filePaths = process.argv.slice(2);

  if (filePaths.length === 0) {
    console.error('Usage: ts-node validate_dkim.ts <path-to-email-json> [more-paths]');
    console.error('Example: ts-node validate_dkim.ts s3_emails/2026-11-04T19-04-29.574944.json');
    process.exit(1);
  }

  let failed = 0;
  for (const filePath of filePaths) {
    try {
      console.log(`File: ${filePath}`);
      const emailData: EmailData = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!(await validateEmail(emailData))) failed++;
    } catch (error) {
      console.error(`Error: ${(error as Error).message}`);
      failed++;
    }
    console.log();
  }

  if (filePaths.length > 1) {
    console.log(`${filePaths.length - failed} of ${filePaths.length} emails verified`);
  }
  process.exit(failed === 0 ? 0 : 1);
}

if (require.main === module) {
  main();
}

export { validateEmail };
