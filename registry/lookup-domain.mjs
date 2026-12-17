#!/usr/bin/env node
// Looks up one mail domain and prints a registry entry for review: mail servers,
// labels, DKIM keys and a log of every lookup, found or not. Fill in source,
// confidence and confidenceReason by hand after reading an official page.
// Usage: node registry/lookup-domain.mjs <domain> [extra selectors...]

import { execFileSync } from 'node:child_process';
import { createPublicKey } from 'node:crypto';

const RESOLVER = '8.8.8.8';
const MIN_BITS = 1024;
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SELECTORS = ['selector1', 'selector2', 'google', 'default', 'mail', 'dkim', 's1', 's2', 'k1', 'k2', 'k3', 'mailjet', 'mandrill', 'apsis', 'ngpweb3', 'rsa1', 'rsa2', 'squarespace', 'stb', 'smtpapi', 'dkimkey1', 'dkimkey2'];

const HOSTS = [[/emailpnl\.com/, 'Vianova'], [/heteml\.jp/, 'Heteml'], [/aruba\.it/, 'Aruba'], [/infomaniak/, 'Infomaniak'], [/ovh\.net/, 'OVH'], [/mxhichina|netease|163\.com/, 'NetEase'], [/mail\.ru/, 'Mail.ru'], [/yandex/, 'Yandex'], [/zoho|mgovcloud/, 'Zoho'], [/privateemail\.com/, 'Namecheap'], [/tucows|hostedemail\.com/, 'Tucows'], [/intermedia/, 'Intermedia'], [/yahoodns|turbify/, 'Turbify'], [/amazonaws\.com|amazonses/, 'Amazon SES'], [/secureserver\.net/, 'GoDaddy'], [/titan\.email/, 'Titan Email'], [/gn\.apc\.org|greennet\.org\.uk/, 'GreenNet'], [/rzone\.de/, 'Strato']];
const FILTERS = [[/messagelabs/, 'MessageLabs'], [/barracuda/, 'Barracuda'], [/fireeye|trellix/, 'FireEye'], [/mguard\.net/, 'Mailguard'], [/arsmtp\.com/, 'AppRiver'], [/mimecast/, 'Mimecast'], [/ppe-hosted\.com|pphosted\.com/, 'Proofpoint'], [/fusemail/, 'Fuse Mail'], [/mailcontrol\.com/, 'Forcepoint'], [/trendmicro/, 'Trend Micro'], [/iphmx\.com/, 'Cisco'], [/sophos\.com/, 'Sophos'], [/spamexperts/, 'SpamExperts'], [/mailspamprotection/, 'SiteGround'], [/mailchannels/, 'MailChannels'], [/megalink/, 'Megalink']];
// Brevo publishes this one key at `mail` for its customers.
const BREVO_KEY = 'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDeMVIzrCa3T14J';
const KEY_HOLDERS = { mailjet: 'Mailjet', mandrill: 'Mandrill', apsis: 'Apsis', ngpweb3: 'NGP VAN', 200608: 'Salesforce' };

const now = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

function dig(...args) {
  try {
    return execFileSync('dig', ['+time=4', '+tries=2', ...args, `@${RESOLVER}`], { encoding: 'utf8' });
  } catch {
    return '';
  }
}

const short = (...args) => dig('+short', ...args).split('\n').filter(line => line && !line.startsWith(';;'));

function networkOf(ip) {
  const reversed = ip.split('.').reverse().join('.');
  const [origin] = short('TXT', `${reversed}.origin.asn.cymru.com`);
  const asn = origin?.replace(/"/g, '').split('|')[0].trim().split(' ')[0];
  if (!asn) return undefined;
  const [name] = short('TXT', `AS${asn}.asn.cymru.com`);
  return name?.replace(/"/g, '').split('|').at(-1).trim();
}

function mailServers(domain) {
  return short('MX', domain)
    .map(line => line.split(' '))
    .filter(([, host]) => host && host !== '.')
    .map(([preference, host]) => {
      const name = host.replace(/\.$/, '');
      const ips = short('A', name).filter(ip => /^[\d.]+$/.test(ip)).sort();
      const ip6 = short('AAAA', name).filter(ip => ip.includes(':')).sort();
      const network = ips[0] && networkOf(ips[0]);
      return { host: name, preference: Number(preference), ips, ...(ip6.length ? { ip6 } : {}), ...(network ? { network } : {}) };
    })
    .sort((a, b) => a.preference - b.preference);
}

function classify(domain, servers, spf = '') {
  const hosts = servers.map(server => server.host.toLowerCase()).join(' ');
  const networks = servers.map(server => server.network ?? '').join(' ');
  const sendsThrough = spf.includes('spf.protection.outlook.com') ? 'Microsoft 365' : spf.includes('_spf.google.com') ? 'Google Workspace' : undefined;
  if (servers.length === 0) return { kind: 'none', label: 'No mail server found' };
  if (/mail\.protection\.outlook\.com/.test(hosts) || /MICROSOFT/.test(networks)) return { kind: 'hosted', provider: 'Microsoft 365', label: 'Third-party mail: Microsoft 365' };
  if (/google\.com/.test(hosts)) return { kind: 'hosted', provider: 'Google Workspace', label: 'Third-party mail: Google Workspace' };
  const host = HOSTS.find(([pattern]) => pattern.test(hosts))?.[1];
  if (host) return { kind: 'hosted', provider: host, label: `Third-party mail: ${host}` };
  const filter = FILTERS.find(([pattern]) => pattern.test(hosts))?.[1];
  if (filter) {
    return sendsThrough
      ? { kind: 'gateway', provider: `${filter}, ${sendsThrough}`, label: `Third-party filter: ${filter}, sends through ${sendsThrough}` }
      : { kind: 'gateway', provider: filter, label: `Third-party filter: ${filter}, mailbox host unknown` };
  }
  if (sendsThrough) return { kind: 'mixed', provider: sendsThrough, label: `Own mail servers, sends through ${sendsThrough}` };
  return { kind: 'own', label: 'Own or rented mail servers' };
}

function heldBy(selector, cname, domain, mail, publicKey) {
  if (publicKey.startsWith(BREVO_KEY)) return 'Brevo';
  if (cname && /onmicrosoft\.com$|dkim\.mail\.microsoft$/.test(cname)) return 'Microsoft';
  if (mail.kind === 'hosted' && mail.provider?.includes('Google') && selector === 'google') return 'Google';
  if (KEY_HOLDERS[selector]) return KEY_HOLDERS[selector];
  const parent = domain.split('.').slice(-2).join('.');
  if (!cname || cname.endsWith(`.${parent}`)) return undefined;
  if (/\.service\.one$/.test(cname)) return 'one.com';
  if (/mandrillapp\.com$/.test(cname)) return 'Mandrill';
  if (/sendgrid\.net$/.test(cname)) return 'SendGrid';
  if (/mcsv\.net$/.test(cname)) return 'Mailchimp';
  return cname.split('.').slice(-2).join('.');
}

function readKey(name) {
  const lines = short('TXT', name);
  const cname = lines.find(line => !line.startsWith('"'))?.replace(/\.$/, '');
  const record = lines.filter(line => line.startsWith('"')).join('').replace(/[" ]/g, '').replace(/\;/g, ';').replace(/\\\d{3}/g, '');
  return { cname, record, publicKey: record.match(/(?:^|;)p=([^;]+)/)?.[1] };
}

function parseKey(publicKey) {
  try {
    return createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
  } catch {
    return undefined;
  }
}

async function archivedSelectors(domain) {
  if (process.env.SKIP_ARCHIVE) return [];
  try {
    const response = await fetch(`https://archive.zk.email/api/key?domain=${domain}`, { headers: { 'user-agent': USER_AGENT } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()).map(entry => entry.selector);
  } catch (error) {
    console.error(`Warning: ZK Email archive unavailable (${error.message}), so its selectors were not checked. It limits request rates, so wait and rerun.`);
    return [];
  }
}

async function main() {
  const [domain, ...extra] = process.argv.slice(2);
  if (!domain) {
    console.error('Usage: node registry/lookup-domain.mjs <domain> [extra selectors...]');
    process.exit(1);
  }

  const observedAt = now();
  const servers = mailServers(domain);
  const spf = short('TXT', domain).find(line => /v=spf1/i.test(line))?.replace(/"/g, '');
  const dmarc = short('TXT', `_dmarc.${domain}`)[0]?.replace(/"/g, '').replace(/mailto:[^@,;\s]+@/g, 'mailto:*@');
  const mail = {
    ...classify(domain, servers, spf),
    observedAt,
    resolver: RESOLVER,
    servers,
    ...(spf ? { spf } : {}),
    ...(dmarc ? { dmarc } : {})
  };

  const base = { resolver: RESOLVER };
  const observations = servers.length
    ? servers.map(server => ({ ...base, observedAt, type: 'mx', name: domain, found: true, value: `${server.preference} ${server.host}`, ip: [...server.ips, ...(server.ip6 ?? [])].join(', ') }))
    : [{ ...base, observedAt, type: 'mx', name: domain, found: false }];

  const status = dig(`_domainkey.${domain}`).match(/status: ([A-Z]+)/)?.[1] ?? 'NO ANSWER';
  observations.push({ ...base, observedAt, type: 'dkim-tree', name: `_domainkey.${domain}`, found: status === 'NOERROR', value: status });

  const selectors = [...new Set([...SELECTORS, domain.split('.')[0], ...extra, ...await archivedSelectors(domain)])];
  const keys = [];
  for (const selector of selectors) {
    const name = `${selector}._domainkey.${domain}`;
    const time = now();
    const { cname, record, publicKey } = readKey(name);
    const key = publicKey && parseKey(publicKey);
    if (publicKey && !key) {
      observations.push({ ...base, observedAt: time, type: 'dkim', name, found: false, value: 'Record published, but the key is truncated and unusable' });
      continue;
    }
    const bits = key?.asymmetricKeyDetails.modulusLength;
    if (key && bits < MIN_BITS) {
      observations.push({ ...base, observedAt: time, type: 'dkim', name, found: false, value: `Record published, but the ${bits}-bit key is too short for this forum to accept` });
      continue;
    }
    observations.push({ ...base, observedAt: time, type: 'dkim', name, found: !!key, ...(cname ? { value: `CNAME ${cname}` } : {}) });
    if (!key) continue;
    const holder = heldBy(selector, cname, domain, mail, publicKey);
    keys.push({
      selector,
      algorithm: record.match(/(?:^|;)k=([^;]+)/)?.[1] ?? 'rsa',
      bits,
      publicKey,
      record,
      ...(cname ? { cname } : {}),
      ...(holder ? { heldBy: holder } : {}),
      observedAt: time
    });
  }

  console.log(JSON.stringify({ domain, source: '', confidence: 0, confidenceReason: '', mail, observations, keys }, null, 1));
}

main();
