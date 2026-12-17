import { describe, expect, it } from 'vitest';
import { searchOrganisations } from './OrgPicker';
import type { RegistryEntity } from './registry';

const options = ['Australia', 'Austria', "Côte d'Ivoire", 'Women’s International League for Peace and Freedom', 'GlobalCoordination.org',
  'International Campaign to Abolish Nuclear Weapons'].map(name => ({ name }) as RegistryEntity);
const names = (query: string) => searchOrganisations(query, options).map(({ name }) => name);

describe('organisation search', () => {
  it('ranks names starting with the query first, then word starts', () => {
    const found = names('aus');
    expect(found.slice(0, 2)).toEqual(['Australia', 'Austria']);
  });

  it('ignores case, accents and apostrophe styles', () => {
    expect(names('COTE D’IV')).toEqual(["Côte d'Ivoire"]);
    expect(names("women's")).toContain('Women’s International League for Peace and Freedom');
  });

  it('finds an organisation by a word inside its name', () => {
    expect(names('coordination')).toContain('GlobalCoordination.org');
    expect(names('abolish')).toContain('International Campaign to Abolish Nuclear Weapons');
  });

  it('returns nothing for no match', () => {
    expect(names('zzzz')).toEqual([]);
  });

  it('offers the instance publishers by default', () => {
    expect(searchOrganisations('north').map(({ name }) => name)).toEqual(['Northland']);
  });
});
