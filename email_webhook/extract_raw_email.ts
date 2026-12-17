import * as fs from 'fs';
import * as path from 'path';
import { decodeRawEmail, verifyRawEmail } from './validate_dkim';

interface EmailData {
  body?: {
    raw_email_base64url?: string | number[];
  };
}

async function main() {
  const args = process.argv.slice(2);
  
  if (args.length === 0) {
    console.error('Usage: ts-node extract_raw_email.ts <path-to-email-json> [output-file]');
    console.error('Example: ts-node extract_raw_email.ts s3_emails/2026-11-04T19-24-29.503272.json');
    console.error('         ts-node extract_raw_email.ts s3_emails/email.json raw_emails/email.eml');
    process.exit(1);
  }
  
  const inputFile = args[0];
  
  try {
    const data = fs.readFileSync(inputFile, 'utf8');
    const emailData: EmailData = JSON.parse(data);
    
    const rawEmailBytes = decodeRawEmail(emailData.body?.raw_email_base64url);
    
    if (!rawEmailBytes) {
      console.error('[ERROR] No raw_email_base64url found in the JSON file');
      process.exit(1);
    }
    
    const rawEmail = rawEmailBytes.toString('utf-8');
    
    let outputFile: string;
    if (args.length > 1) {
      outputFile = args[1];
    } else {
      const baseName = path.basename(inputFile, '.json');
      const outputDir = 'raw_emails';
      if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
      }
      outputFile = path.join(outputDir, `${baseName}.eml`);
    }
    
    const outputDir = path.dirname(outputFile);
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }
    
    fs.writeFileSync(outputFile, rawEmailBytes);
    
    console.log('[OK] Raw email extracted successfully');
    console.log(`Input:  ${inputFile}`);
    console.log(`Output: ${outputFile}`);
    console.log(`Size:   ${rawEmailBytes.length} bytes`);
    
    const fromMatch = rawEmail.match(/^From: (.+)$/m);
    const toMatch = rawEmail.match(/^To: (.+)$/m);
    const subjectMatch = rawEmail.match(/^Subject: (.+)$/m);
    const dateMatch = rawEmail.match(/^Date: (.+)$/m);
    
    if (fromMatch || toMatch || subjectMatch || dateMatch) {
      console.log('\nEmail Headers:');
      if (fromMatch) console.log(`   From:    ${fromMatch[1]}`);
      if (toMatch) console.log(`   To:      ${toMatch[1]}`);
      if (subjectMatch) console.log(`   Subject: ${subjectMatch[1]}`);
      if (dateMatch) console.log(`   Date:    ${dateMatch[1]}`);
    }
    
    const { check, from, reason } = await verifyRawEmail(rawEmailBytes);
    console.log(check ? `\n[OK] DKIM verified: ${check.domain} signed this email from ${from}` : `\n[WARN] DKIM not verified: ${reason}`);
    
  } catch (error) {
    console.error(`[ERROR] ${(error as Error).message}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}