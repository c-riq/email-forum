import { HIGH_CONFIDENCE } from '@email-forum/mail';
import { FORUM } from './config';
import type { ForumEntry } from './forum';

// Groups are instance data, listed in forum.json.
export type Group = string;

export interface Observation {
  observedAt: string;
  type: 'page' | 'search' | 'email' | 'mx' | 'dkim-tree' | 'dkim';
  name: string;
  found: boolean;
  value?: string;
  status?: number;
  ip?: string;
  resolver?: string;
}

export interface RegistryKey {
  selector: string;
  algorithm: string;
  bits: number;
  publicKey: string;
  record: string;
  cname?: string;
  heldBy?: string;
  observedAt: string;
}

export interface MailServer {
  host: string;
  preference: number;
  ips: string[];
  ip6?: string[];
  network?: string;
}

export interface RegistryMail {
  kind: 'hosted' | 'gateway' | 'mixed' | 'own' | 'none';
  provider?: string;
  label: string;
  observedAt: string;
  resolver: string;
  servers: MailServer[];
  spf?: string;
  dmarc?: string;
  autodiscover?: string;
}

export interface RegistryDomain {
  domain: string;
  source: string;
  confidence: number;
  confidenceReason: string;
  note?: string;
  mail: RegistryMail;
  keys: RegistryKey[];
  observations: Observation[];
}

export interface KeyShare {
  kind: 'organisation' | 'provider' | 'unexplained';
  domains: string[];
}

// A person the organisation names to speak for it, from any mailbox. On a
// shared domain such as gmail.com, DKIM proves the exact address.
export interface Representative {
  name: string;
  email: string;
  addedAt: string;
  source: string;
}

export interface RegistryEntity {
  name: string;
  group: Group;
  iso?: string;
  representatives?: Representative[];
  note?: string;
  domains: RegistryDomain[];
  observations?: Observation[];
}

// The instance's registry, from forum/registry.json.
export let REGISTRY: RegistryEntity[] = [];

export function setRegistry(registry: RegistryEntity[]) {
  REGISTRY = registry;
}

export const groups = () => FORUM.groups;
export const allGroups = () => groups().map(({ group }) => group);
export const groupLabel = (group: Group) => groups().find(item => item.group === group)?.label ?? group;

export const knownDomains = ({ domains }: RegistryEntity) =>
  domains.filter(({ confidence }) => confidence >= HIGH_CONFIDENCE);

// Counts only domains the forum shows, so a share never names a hidden one.
export function keyShare(key: RegistryKey, domain: string, registry = REGISTRY): KeyShare | undefined {
  const holders = registry.flatMap(entity => knownDomains(entity)
    .filter(known => known.domain !== domain && known.keys.some(other => other.publicKey === key.publicKey))
    .map(known => ({ entity, domain: known.domain })));
  if (holders.length === 0) return undefined;
  const domains = holders.map(holder => holder.domain);
  const owner = registry.find(entity => knownDomains(entity).some(known => known.domain === domain));
  if (holders.every(holder => holder.entity === owner)) return { kind: 'organisation', domains };
  return { kind: key.heldBy ? 'provider' : 'unexplained', domains };
}

export const usesThirdParty = (entity: RegistryEntity) =>
  knownDomains(entity).some(({ mail }) => mail.kind === 'hosted' || mail.kind === 'gateway' || mail.kind === 'mixed');

// Groups match the DKIM signing domain, so a key rotation keeps an entity in
// them. A representative's mail counts for the organisation it was sent for.
export function inGroups(groups: Group[], registry = REGISTRY) {
  const domains = new Set(registry
    .filter(entity => groups.includes(entity.group))
    .flatMap(entity => knownDomains(entity).map(known => known.domain)));
  return ({ check, representing }: ForumEntry) => {
    const domain = representing ?? check?.domain;
    return !!domain && domains.has(domain);
  };
}

// An organisation that names representatives publishes through them alone.
// Without any, every address on its domains that DKIM signs may publish.
export const representativesOnly = (entity: RegistryEntity) => (entity.representatives?.length ?? 0) > 0;

const representativeOf = (entity: RegistryEntity, email: string | undefined) =>
  entity.representatives?.find(candidate => candidate.email.toLowerCase() === email?.trim().toLowerCase());

// Whether this sender may speak for the organisation.
export const mayPublishFor = (entity: RegistryEntity, email: string | undefined) =>
  representativesOnly(entity) ? !!representativeOf(entity, email) : true;

// The registry entity an entry speaks for: the owner of its signing domain,
// or of the domain a representative published for.
export function entityOf(entry: ForumEntry, registry = REGISTRY): RegistryEntity | undefined {
  const domain = entry.representing ?? entry.check?.domain;
  return registry.find(entity => knownDomains(entity).some(known => known.domain === domain));
}

// Only verified mail from a known registry domain, with the organisation's
// registry name as Author, reaches the forum, and only from its
// representatives if it has named any. Everything else is dropped before
// aggregation and only logged to the browser console.
export function fromRegistry(registry = REGISTRY) {
  return (entry: ForumEntry) => {
    const entity = entityOf(entry, registry);
    return entry.trust === 'verified' && !!entity && entry.statement?.author === entity.name && mayPublishFor(entity, entry.from);
  };
}

const TRUST_LABELS: Record<Exclude<ForumEntry['trust'], 'verified'>, string> = {
  'domain-mismatch': 'Domain mismatch',
  'dkim-failed': 'DKIM failed',
  'key-unavailable': 'Key unavailable',
  'wrong-recipient': 'Wrong recipient',
  'invalid-statement': 'Invalid statement'
};

// Why the forum does not show an entry, for the debug list.
export function hiddenReason(entry: ForumEntry, registry = REGISTRY): { label: string; detail: string } {
  if (entry.trust !== 'verified') return { label: TRUST_LABELS[entry.trust], detail: entry.reason ?? '' };
  const entity = entityOf(entry, registry);
  const represented = publishersFor(entry.from, registry).find(({ representative }) => representative);
  if (!entity && represented) {
    return {
      label: 'Wrong publishing domain',
      detail: `${entry.from} represents ${represented.entity.name}, but the statement's Publishing domain is ` +
        `${entry.statement?.domain}, not ${represented.domain}`
    };
  }
  if (!entity) return { label: 'Not in registry', detail: `Signed by ${entry.check?.domain}, which is not a known registry domain` };
  if (!mayPublishFor(entity, entry.from)) {
    return { label: 'Not a representative', detail: `${entity.name} publishes only through its representatives, and ${entry.from} is not one` };
  }
  return { label: 'Wrong author', detail: `Author is "${entry.statement?.author}", but must be "${entity.name}", the registry name for this domain` };
}

export interface Publisher {
  entity: RegistryEntity;
  domain: string;
  representative?: Representative;
}

// The organisations an address may publish for: any that names it as a
// representative, and the owner of its mail domain unless that owner
// publishes through representatives only.
export function publishersFor(email: string | undefined, registry = REGISTRY): Publisher[] {
  const address = email?.trim().toLowerCase() ?? '';
  const mailDomain = address.split('@')[1];
  if (!mailDomain) return [];
  return registry.flatMap(entity => {
    const known = knownDomains(entity).map(({ domain }) => domain);
    if (known.length === 0) return [];
    const representative = representativeOf(entity, address);
    const own = known.find(domain => mailDomain === domain || mailDomain.endsWith('.' + domain));
    if (representative) return [{ entity, domain: own ?? known[0], representative }];
    return own && !representativesOnly(entity) ? [{ entity, domain: own }] : [];
  });
}

// Every known domain of the organisations an address may publish for. The
// composer cannot tell which of an organisation's domains will send, so any
// of them is accepted as the Publishing domain.
export const representedDomains = (from: string, registry = REGISTRY) =>
  publishersFor(from, registry).flatMap(({ entity }) => knownDomains(entity).map(({ domain }) => domain));

export const isRepresentative = (from: string | undefined, registry = REGISTRY) =>
  publishersFor(from, registry).some(({ representative }) => representative);

// What a sender needs to know before writing for an organisation: its
// registered representatives, or else the domains whose DKIM keys are known.
export function sendingAdvice(entity: RegistryEntity) {
  return {
    dkimDomains: representativesOnly(entity) ? [] : knownDomains(entity).filter(({ keys }) => keys.length > 0).map(({ domain }) => domain),
    representatives: entity.representatives ?? []
  };
}

// Organisations a statement can be written for, by group and then name.
export const publishers = (registry = REGISTRY) => groups().flatMap(({ group }) =>
  registry.filter(entity => entity.group === group && knownDomains(entity).length > 0)
    .sort((a, b) => a.name.localeCompare(b.name)));
