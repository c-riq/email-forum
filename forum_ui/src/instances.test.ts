import { describe, expect, it } from 'vitest';
import { instanceIds, readInstance } from '../dev/instance';
import { SCHEMA_VERSION } from './config';
import { knownDomains } from './registry';

// The software is updated for every instance at once, so it must read each one's data.
describe.each(instanceIds())('instance %s', id => {
  const { forum, registry } = readInstance(id);

  it('is readable by this software', () => {
    expect(forum.id).toBe(id);
    expect(forum.schemaVersion).toBeLessThanOrEqual(SCHEMA_VERSION);
    expect(forum.address).toMatch(/^[^@\s]+@[^@\s]+$/);
    expect(forum.aws.uploadUrl).toMatch(/^https:\/\/|^$/);
  });

  it('puts every entity in one of its groups, under a unique name', () => {
    const groups = forum.groups.map(({ group }) => group);
    expect(groups.length).toBeGreaterThan(0);
    expect(registry.filter(entity => !groups.includes(entity.group)).map(({ name }) => name)).toEqual([]);
    const names = registry.map(({ name }) => name);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });

  it('gives each known domain a single owner', () => {
    const domains = registry.flatMap(entity => knownDomains(entity).map(({ domain }) => domain));
    expect(domains.filter((domain, index) => domains.indexOf(domain) !== index)).toEqual([]);
  });
});
