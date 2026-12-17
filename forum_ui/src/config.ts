// The software is the same for every forum. What makes a forum, its address,
// groups, texts and registry, is instance data under config/instances/<id>/, deployed
// next to the UI under forum/ and loaded at startup.

// The newest forum.json format this software reads. Older ones must keep working.
export const SCHEMA_VERSION = 1;

export interface ForumGroup {
  group: string;
  label: string;
  // Where the members of the group come from, shown on the Groups page.
  source: string;
}

export interface ForumConfig {
  schemaVersion: number;
  id: string;
  address: string;
  // Other addresses that count as the forum's, such as a common misspelling.
  aliases?: string[];
  domain: string;
  eyebrow: string;
  title: string;
  // A label next to the title, such as "Proof of concept".
  badge?: string;
  searchExample: string;
  groups: ForumGroup[];
  theme?: { accent: string; accentDark: string };
  operator: {
    name: string;
    url: string;
    contact: string;
    copyright: string;
    legal: string;
    legalUrl: string;
  };
  aws: {
    profile: string;
    region: string;
    zone: string;
    projectName: string;
    privateBucket: string;
    publicBucket: string;
    stagingBucket: string;
    uploadUrl: string;
  };
}

export let FORUM: ForumConfig;
export let FORUM_ADDRESS: string;
export let FORUM_ADDRESSES: string[];

// Emails load straight from the bucket, so new ones appear without CloudFront
// caching, and its default root object would answer the bucket listing request.
export let BUCKET_URL: string;

// Takes PDFs into a private bucket. The webhook publishes one only when a signed
// statement lists its hash.
export let UPLOAD_URL: string;

// The software every forum runs, the same for all instances.
export const SOURCE_URL = 'https://github.com/c-riq/email-forum';

export const DOH_URLS: string[] = import.meta.env.VITE_DOH_URLS?.split(',') ?? [
  'https://dns.google/resolve',
  'https://cloudflare-dns.com/dns-query'
];

export function configure(forum: ForumConfig) {
  if (!(forum.schemaVersion <= SCHEMA_VERSION)) {
    throw new Error(`forum.json has schema version ${forum.schemaVersion}, this software reads up to ${SCHEMA_VERSION}`);
  }
  FORUM = forum;
  FORUM_ADDRESS = forum.address;
  FORUM_ADDRESSES = [forum.address, ...(forum.aliases ?? [])];
  BUCKET_URL = import.meta.env.VITE_BUCKET_URL ?? `https://${forum.aws.publicBucket}.s3.${forum.aws.region}.amazonaws.com`;
  UPLOAD_URL = import.meta.env.VITE_UPLOAD_URL ?? forum.aws.uploadUrl;
}
