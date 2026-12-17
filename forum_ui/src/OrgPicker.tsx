import { useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { FORUM } from './config';
import { groupLabel, publishers } from './registry';
import type { RegistryEntity } from './registry';

// Matching ignores case, accents and apostrophe styles, so "cote" finds "Côte d’Ivoire".
export const fold = (text: string) =>
  text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’‘`]/g, "'").toLowerCase();

const LIMIT = 50;

// Names starting with the query come first, then a word starting with it, then any match.
export function searchOrganisations(query: string, options: RegistryEntity[] = publishers()): RegistryEntity[] {
  const needle = fold(query.trim());
  if (!needle) return options.slice(0, LIMIT);
  const rank = (entity: RegistryEntity) => {
    const name = fold(entity.name);
    if (name.startsWith(needle)) return 0;
    if (name.includes(' ' + needle) || name.includes('(' + needle)) return 1;
    return name.includes(needle) ? 2 : -1;
  };
  return options
    .map(entity => ({ entity, rank: rank(entity) }))
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.entity.name.localeCompare(b.entity.name))
    .slice(0, LIMIT)
    .map(({ entity }) => entity);
}

function Highlight({ text, query }: { text: string; query: string }) {
  const needle = fold(query.trim());
  // Folding keeps one character per character for these names, so indexes line up.
  const start = needle ? fold(text).indexOf(needle) : -1;
  if (start < 0 || fold(text).length !== text.length) return <>{text}</>;
  return <>{text.slice(0, start)}<mark>{text.slice(start, start + needle.length)}</mark>{text.slice(start + needle.length)}</>;
}

// Typing only searches. The choice changes on Enter or click, Escape and
// leaving the field restore it, and × clears it.
export function OrgPicker({ value, onChange }: { value: RegistryEntity | undefined; onChange: (name: string) => void }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState(value?.name ?? '');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const options = useMemo(() => publishers(), []);
  const results = useMemo(() => searchOrganisations(query === value?.name ? '' : query, options), [query, value, options]);

  const choose = (entity: RegistryEntity) => {
    onChange(entity.name);
    setQuery(entity.name);
    setOpen(false);
  };

  const move = (step: number) => {
    const next = (active + step + results.length) % results.length;
    setActive(next);
    list.current?.children[next]?.scrollIntoView({ block: 'nearest' });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) setOpen(true);
      else if (results.length > 0) move(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Enter' && open && results[active]) {
      event.preventDefault();
      choose(results[active]);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      setOpen(false);
      setQuery(value?.name ?? '');
    }
  };

  return (
    <div className="combobox">
      <div className="combobox-field">
        <input
          ref={input}
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open && results[active] ? `${id}-${active}` : undefined}
          placeholder={`Type to search, e.g. ${FORUM.searchExample}`}
          value={query}
          onChange={event => {
            setQuery(event.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={event => { event.target.select(); setOpen(true); }}
          onBlur={() => { setOpen(false); setQuery(value?.name ?? ''); }}
          onKeyDown={onKeyDown}
        />
        {query && (
          <button type="button" className="combobox-clear" aria-label="Clear organisation"
            onMouseDown={event => event.preventDefault()}
            onClick={() => { onChange(''); setQuery(''); setActive(0); setOpen(true); input.current?.focus(); }}>
            ×
          </button>
        )}
      </div>
      {open && (
        <ul ref={list} className="combobox-list" id={`${id}-list`} role="listbox">
          {results.length === 0 && <li className="combobox-empty">No organisation matches “{query}”</li>}
          {results.map((entity, index) => (
            <li
              key={entity.name}
              id={`${id}-${index}`}
              role="option"
              aria-selected={index === active}
              className={index === active ? 'active' : undefined}
              onMouseDown={event => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(entity)}
            >
              <span><Highlight text={entity.name} query={query} /></span>
              <span className="muted">{groupLabel(entity.group)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
