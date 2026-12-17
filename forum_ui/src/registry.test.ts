import { describe, expect, it } from 'vitest';
import { allowedSenders } from '@email-forum/mail';
import type { DkimCheck } from '@email-forum/mail';
import type { ForumEntry } from './forum';
import { fromRegistry, hiddenReason, inGroups, isRepresentative, knownDomains, publishersFor, REGISTRY, representedDomains, sendingAdvice } from './registry';
import type { RegistryEntity, RegistryMail } from './registry';

const mail: RegistryMail = { kind: 'own', label: '', observedAt: '', resolver: '', servers: [] };
const registry: RegistryEntity[] = [
  { name: 'A', group: 'party', iso: 'AT', domains: [{ domain: 'a.example', source: 'https://a.example', confidence: 0.99, confidenceReason: '', mail, observations: [], keys: [{ selector: 's', algorithm: 'rsa', bits: 2048, publicKey: 'KEY', record: 'p=KEY', observedAt: '2026-11-06T00:00:00Z' }] }] },
  { name: 'B', group: 'ngo', representatives: [{ name: 'Bo', email: 'Bo@gmail.com', addedAt: '', source: '' }], domains: [{ domain: 'b.example', source: 'https://b.example', confidence: 0.99, confidenceReason: '', mail, observations: [], keys: [] }] },
  { name: 'C', group: 'party', domains: [{ domain: 'c.example', source: 'https://c.example', confidence: 0.9, confidenceReason: '', mail, observations: [], keys: [] }] }
];
// Signed for domain, with the registry name of its owner as Author by default.
const signedBy = (domain: string, publicKey = 'KEY', trust = 'verified', author = domain === 'gmail.com' ? 'Gmail' : domain[0].toUpperCase()) =>
  ({ trust, check: { domain, publicKey } as DkimCheck, statement: { author } }) as ForumEntry;

describe('fromRegistry', () => {
  const listed = fromRegistry(registry);

  it('lets through verified mail from a known registry domain, after a key rotation too', () => {
    expect(listed(signedBy('a.example'))).toBe(true);
    expect(listed(signedBy('a.example', 'NEW'))).toBe(true);
  });

  it('lets only representatives publish for an organisation that has named them', () => {
    expect(listed({ ...signedBy('b.example'), from: 'office@b.example' })).toBe(false);
    expect(hiddenReason({ ...signedBy('b.example'), from: 'office@b.example' }, registry)).toEqual({
      label: 'Not a representative', detail: 'B publishes only through its representatives, and office@b.example is not one'
    });
    const rep: RegistryEntity[] = [{ ...registry[1], representatives: [{ name: 'Di', email: 'di@b.example', addedAt: '', source: '' }] }];
    expect(fromRegistry(rep)({ ...signedBy('b.example'), from: 'Di@b.example' })).toBe(true);
  });

  it('drops unlisted, low-confidence and unverified mail', () => {
    expect(listed(signedBy('other.example'))).toBe(false);
    expect(listed(signedBy('sub.a.example'))).toBe(false);
    expect(listed(signedBy('c.example'))).toBe(false);
    expect(listed(signedBy('a.example', 'KEY', 'dkim-failed'))).toBe(false);
  });

  it('requires the registry name of the organisation as Author', () => {
    expect(listed(signedBy('a.example', 'KEY', 'verified', 'Ministry of A'))).toBe(false);
    expect(hiddenReason(signedBy('a.example', 'KEY', 'verified', 'Ministry of A'), registry)).toEqual({
      label: 'Wrong author', detail: 'Author is "Ministry of A", but must be "A", the registry name for this domain'
    });
  });

  it('tells a representative when the statement was not published for their organisation', () => {
    const entry = { ...signedBy('gmail.com'), from: 'bo@gmail.com', statement: { author: 'Bo', domain: 'gmail.com' } } as ForumEntry;
    expect(hiddenReason(entry, registry)).toEqual({
      label: 'Wrong publishing domain',
      detail: "bo@gmail.com represents B, but the statement's Publishing domain is gmail.com, not b.example"
    });
  });

  it('explains why an email is not shown', () => {
    expect(hiddenReason(signedBy('gmail.com'))).toEqual({ label: 'Not in registry', detail: 'Signed by gmail.com, which is not a known registry domain' });
    expect(hiddenReason({ ...signedBy('a.example', 'KEY', 'dkim-failed'), reason: 'Body hash does not match' }))
      .toEqual({ label: 'DKIM failed', detail: 'Body hash does not match' });
  });
});

describe('representatives', () => {
  it('recognises a representative, in any case', () => {
    expect(isRepresentative('bo@GMAIL.com', registry)).toBe(true);
    expect(isRepresentative('eve@gmail.com', registry)).toBe(false);
    expect(isRepresentative('x@a.example', registry)).toBe(false);
  });

  it('lets a sender publish for any known domain of its organisation', () => {
    const two: RegistryEntity[] = [{ ...registry[0], domains: [registry[0].domains[0], { ...registry[0].domains[0], domain: 'a2.example' }] }];
    expect(representedDomains('x@a2.example', two)).toEqual(['a.example', 'a2.example']);
    expect(representedDomains('bo@gmail.com', registry)).toEqual(['b.example']);
  });

  it('tells a sender which domains have DKIM keys and who represents the organisation', () => {
    expect(sendingAdvice(registry[0])).toEqual({ dkimDomains: ['a.example'], representatives: [] });
    expect(sendingAdvice(registry[1])).toMatchObject({ dkimDomains: [], representatives: [{ name: 'Bo' }] });
  });

  it('counts a representative for their organisation, not the mail domain', () => {
    const entry = { ...signedBy('gmail.com', 'KEY', 'verified', 'B'), from: 'bo@gmail.com', representing: 'b.example' } as ForumEntry;
    expect(fromRegistry(registry)(entry)).toBe(true);
    expect(inGroups(['ngo'], registry)(entry)).toBe(true);
    expect(inGroups(['party'], registry)(entry)).toBe(false);
  });
});

describe('publishersFor', () => {
  it('offers the owner of the mail domain, including from a subdomain', () => {
    expect(publishersFor('x@a.example', registry).map(({ entity, domain }) => [entity.name, domain])).toEqual([['A', 'a.example']]);
    expect(publishersFor('x@mail.a.example', registry).map(({ domain }) => domain)).toEqual(['a.example']);
  });

  it('offers the organisation a representative speaks for, and nothing to others', () => {
    expect(publishersFor('bo@gmail.com', registry)).toMatchObject([{ entity: { name: 'B' }, domain: 'b.example', representative: { name: 'Bo' } }]);
    expect(publishersFor('eve@gmail.com', registry)).toEqual([]);
    expect(publishersFor('x@c.example', registry)).toEqual([]);
  });

  it('offers no publisher to a domain address of an organisation with representatives', () => {
    expect(publishersFor('office@b.example', registry)).toEqual([]);
    expect(representedDomains('office@b.example', registry)).toEqual([]);
  });
});

describe('inGroups', () => {
  it('matches the signing domain of a ticked group', () => {
    const party = inGroups(['party'], registry);
    expect(party(signedBy('a.example'))).toBe(true);
    expect(party(signedBy('b.example'))).toBe(false);
  });

  it('combines ticked groups, and shows nothing with none ticked', () => {
    expect(inGroups(['party', 'ngo'], registry)(signedBy('b.example'))).toBe(true);
    expect(inGroups([], registry)(signedBy('a.example'))).toBe(false);
  });
});

describe('instance registry', () => {
  it('lets the webhook publish from the same senders the forum shows', () => {
    const allowed = allowedSenders(REGISTRY);
    const known = REGISTRY.filter(entity => !entity.representatives?.length).flatMap(entity => knownDomains(entity).map(({ domain }) => domain));
    expect([...allowed.domains].sort()).toEqual([...new Set(known)].sort());
    const representatives = REGISTRY.flatMap(entity => (entity.representatives ?? []).map(({ email }) => email));
    expect([...allowed.representatives].sort()).toEqual(representatives.filter(email => isRepresentative(email)).map(email => email.toLowerCase()).sort());
  });
});
