import { useState } from 'react';
import type { ReactNode } from 'react';
import { FORUM } from './config';
import { groups as forumGroups, keyShare, knownDomains, REGISTRY, usesThirdParty } from './registry';
import type { Group, KeyShare, Observation, RegistryDomain, RegistryEntity, RegistryKey, RegistryMail } from './registry';

const toggled = <T,>(list: T[], value: T) =>
  list.includes(value) ? list.filter(item => item !== value) : [...list, value];

export function Filter({ groups, onChange, children }: { groups: Group[]; onChange: (groups: Group[]) => void; children?: ReactNode }) {
  return (
    <section className="filter" aria-label="Filter">
      <div className="filter-groups">
        {/* With a single group there is nothing to filter, so only the buttons show. */}
        {forumGroups().length > 1 && forumGroups().map(({ group, label }) => (
          <label key={group}>
            <input type="checkbox" checked={groups.includes(group)} onChange={() => onChange(toggled(groups, group))} />
            {label}
          </label>
        ))}
        {children}
      </div>
    </section>
  );
}

const formatObserved = (time: string) => `${time.slice(0, 16).replace('T', ' ')} UTC`;

const LOOKUP_LABELS: Record<Observation['type'], string> = {
  page: 'Page',
  search: 'Web search',
  email: 'Real email',
  mx: 'Mail server',
  'dkim-tree': 'DKIM records',
  dkim: 'DKIM key'
};

// DKIM keys are TXT records, which have no server IP of their own.
const hasServerIp = ({ type }: Observation) => type === 'page' || type === 'mx' || type === 'email';

// Shows its text on hover, and on tap or keyboard focus.
function InfoTip({ text }: { text: string }) {
  return (
    <span className="info" tabIndex={0} aria-label={text}>
      i<span className="tip" role="tooltip">{text}</span>
    </span>
  );
}

function Heading({ label, info }: { label: string; info?: string }) {
  return <>{label}{info && <> <InfoTip text={info} /></>}</>;
}

const LOG_INFO = {
  observed: 'When the lookup was made, in UTC.',
  lookup: 'A page read, a web search, a real email, or a DNS query for mail servers or DKIM records.',
  result: 'What the lookup found. Only successful lookups are listed. Failed ones are kept in the registry data as a record of what was tried.',
  ip: 'The web or mail server that answered. DNS records have no server IP of their own, so they show a dash.',
  resolver: 'The public DNS resolver that answered the query.'
};

const SERVER_INFO = {
  priority: 'The MX preference. Mail goes to the lowest number first.',
  ip: 'Addresses the host name resolves to.',
  network: 'Who runs the network that holds the first address, from the Team Cymru IP lookup service.'
};

// Failed lookups stay in the data as the record of what was tried, but only successes are listed here.
function ObservationLog({ title, observations }: { title: string; observations: Observation[] }) {
  const found = observations.filter(observation => observation.found);
  if (found.length === 0) return null;
  return (
    <details className="log">
      <summary>{title} ({found.length})</summary>
      <div className="log-scroll">
        <table>
          <thead>
            <tr>
              <th><Heading label="Observed" info={LOG_INFO.observed} /></th>
              <th><Heading label="Lookup" info={LOG_INFO.lookup} /></th>
              <th>Name</th>
              <th><Heading label="Result" info={LOG_INFO.result} /></th>
              <th><Heading label="IP" info={LOG_INFO.ip} /></th>
              <th><Heading label="Resolver" info={LOG_INFO.resolver} /></th>
            </tr>
          </thead>
          <tbody>
            {found.map((observation, index) => (
              <tr key={index}>
                <td>{formatObserved(observation.observedAt)}</td>
                <td>{LOOKUP_LABELS[observation.type]}</td>
                <td>{observation.name}</td>
                <td>{observation.value ?? 'Found'}</td>
                <td>{hasServerIp(observation) ? observation.ip ?? '–' : '–'}</td>
                <td>{observation.resolver ?? '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function MailServers({ mail }: { mail: RegistryMail }) {
  return (
    <>
      <p className={mail.kind === 'own' || mail.kind === 'none' ? 'mail-label' : 'mail-label third-party'}>
        {mail.label} <span className="muted">observed {formatObserved(mail.observedAt)}</span>
      </p>
      {mail.servers.length > 0 && (
        <details className="log">
          <summary>Mail servers ({mail.servers.length})</summary>
          <div className="log-scroll">
            <table>
              <thead>
                <tr>
                  <th><Heading label="Priority" info={SERVER_INFO.priority} /></th>
                  <th>Host</th>
                  <th><Heading label="IP" info={SERVER_INFO.ip} /></th>
                  <th><Heading label="Network" info={SERVER_INFO.network} /></th>
                </tr>
              </thead>
              <tbody>
                {mail.servers.map(server => (
                  <tr key={server.host}>
                    <td>{server.preference}</td>
                    <td>{server.host}</td>
                    <td>{[...server.ips, ...(server.ip6 ?? [])].join(', ') || 'Not found'}</td>
                    <td>{server.network ?? 'Not found'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted">SPF: {mail.spf ?? 'Not found'}</p>
          <p className="muted">DMARC: {mail.dmarc ?? 'Not found'}</p>
        </details>
      )}
    </>
  );
}

function keySummary({ selector, algorithm, bits, observedAt, cname, heldBy }: RegistryKey) {
  return `${selector}, ${algorithm} ${bits} bit, observed ${formatObserved(observedAt)}` +
    (heldBy ? `, private key held by ${heldBy}` : '') +
    (cname ? `, via ${cname}` : '');
}

function missingKey(observations: Observation[], mail: RegistryMail) {
  const tree = observations.find(observation => observation.type === 'dkim-tree');
  const when = tree && ` Observed ${formatObserved(tree.observedAt)}.`;
  if (tree?.found) return `Not found: DNS indicates DKIM is set up, but no selector tried matched.${when}`;
  if (tree?.value === 'NXDOMAIN' && mail.provider?.includes('Microsoft')) {
    return `Not found: DKIM is not set up for this domain on Microsoft 365, so Microsoft does not sign its mail and it cannot verify here.${when}`;
  }
  return tree?.value === 'NXDOMAIN'
    ? `Not found: DNS shows no DKIM records.${when}`
    : `Not found: the DNS lookup gave no answer.${when}`;
}

function KeyIcon({ found }: { found: boolean }) {
  return (
    <svg className={found ? 'icon found' : 'icon'} viewBox="0 0 16 16" role="img" aria-label={found ? 'Key found' : 'No key found'}>
      <title>{found ? 'Key found' : 'No key found'}</title>
      <circle cx="5" cy="8" r="3.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8.25 8H14.5M12 8v2.5M14.5 8v2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function CloudIcon() {
  return (
    <svg className="icon cloud" viewBox="0 0 16 16" role="img" aria-label="Third party">
      <title>Third party appears to hold the key</title>
      <path d="M4.5 12.5a3 3 0 0 1-.4-6 4 4 0 0 1 7.7-.8 3.4 3.4 0 0 1-.3 6.8z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

const SHARE_LABELS: Record<KeyShare['kind'], string> = {
  organisation: 'Key shared within this organisation',
  provider: 'Provider key shared with other customers',
  unexplained: 'Key shared with an unrelated domain, unexplained'
};

function ShareIcon({ kind }: { kind: KeyShare['kind'] }) {
  return (
    <svg className={`icon share ${kind}`} viewBox="0 0 16 16" role="img" aria-label={SHARE_LABELS[kind]}>
      <title>{SHARE_LABELS[kind]}</title>
      <circle cx="6" cy="8" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="10" cy="8" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

// The most serious share on a domain decides its icon.
function domainShare({ domain, keys }: RegistryDomain) {
  const kinds = keys.flatMap(key => keyShare(key, domain)?.kind ?? []);
  return (['unexplained', 'provider', 'organisation'] as const).find(kind => kinds.includes(kind));
}

function ShareNote({ share, heldBy }: { share: KeyShare; heldBy?: string }) {
  const domains = share.domains.join(', ');
  if (share.kind === 'organisation') return <p className="muted">Same key as {domains}, within this organisation.</p>;
  if (share.kind === 'provider') return <p className="muted">{heldBy} uses this same key for other customers, including {domains}.</p>;
  return <p className="result bad">Same key as {domains}, unexplained: whoever holds the private key can sign for all of them.</p>;
}

function ThirdParty({ known }: { known: RegistryDomain }) {
  const holders = [...new Set(known.keys.flatMap(key => (key.heldBy ? [key.heldBy] : [])))];
  if (holders.length > 0) return <><CloudIcon /> {holders.join(', ')}</>;
  if (known.keys.length > 0) return <span className="muted">None apparent</span>;
  return known.mail.provider ? <span className="muted">Mail: {known.mail.provider}</span> : null;
}

function Details({ entity, known }: { entity: RegistryEntity; known: RegistryDomain }) {
  const { domain, source, note, mail, keys, observations, confidence, confidenceReason } = known;
  return (
    <div className="details">
      <p>{entity.name}{entity.iso && ` (${entity.iso})`}, <strong>{domain}</strong> <a className="muted" href={source}>Source</a></p>
      <p className="muted">Confidence {confidence}: {confidenceReason}</p>
      {note && <p className="muted">{note}</p>}
      {entity.representatives?.map(({ name, email, source }) => (
        <p className="muted" key={email}>Representative: {name}, {email}. {source}.</p>
      ))}
      <MailServers mail={mail} />
      {keys.length === 0 && <p className="muted">{missingKey(observations, mail)}</p>}
      {keys.map(key => {
        const share = keyShare(key, domain);
        return (
          <div className="member-key" key={key.selector}>
            <p className="muted">{keySummary(key)}</p>
            <code className="value">{key.publicKey}</code>
            {share && <ShareNote share={share} heldBy={key.heldBy} />}
          </div>
        );
      })}
      <ObservationLog title="DNS log" observations={observations} />
      {entity.observations && <ObservationLog title="Pages checked" observations={entity.observations} />}
    </div>
  );
}

function Name({ entity }: { entity: RegistryEntity }) {
  return <span className="row-name">{entity.name} {entity.iso && <span className="muted">{entity.iso}</span>}</span>;
}

export function GroupsPage() {
  const [group, setGroup] = useState<Group>(forumGroups()[0].group);
  const [open, setOpen] = useState<string | null>(null);
  const members = REGISTRY.filter(entity => entity.group === group).sort((a, b) => a.name.localeCompare(b.name));
  const known = members.filter(entity => knownDomains(entity).length > 0);
  const keyCount = known.flatMap(knownDomains).flatMap(({ keys }) => keys).length;

  return (
    <main className="groups">
      <p className="notice caution">
        <strong>Proof of concept.</strong> This data is not yet reliable. Domains, DKIM keys and mail providers were
        collected in a first pass and may be incomplete or wrong. If something about your organisation is wrong,
        please tell us at <a href={`mailto:${FORUM.operator.contact}`}>{FORUM.operator.contact}</a>.
      </p>
      {forumGroups().length > 1 && <nav className="pages" aria-label="Groups">
        {forumGroups().map(({ group: value, label }) => (
          <button key={value} aria-current={value === group ? 'true' : undefined} onClick={() => { setGroup(value); setOpen(null); }}>{label}</button>
        ))}
      </nav>}
      <section className="group">
        <p className="muted">
          {known.length} of {members.length} known, {keyCount} DKIM {keyCount === 1 ? 'key' : 'keys'}, {known.filter(usesThirdParty).length} on third-party mail{' '}
          <InfoTip text="Known means a mail domain with confidence of 0.98 or more, set by reading an official page or list. Lower-confidence domains stay in the data and show as Unknown. Third-party mail means mail servers, a filter or outgoing mail run by a provider such as Microsoft 365 or Google Workspace." />
        </p>
        <p className="legend muted">
          <span><KeyIcon found /> Key found</span>
          <span><KeyIcon found={false} /> No key found</span>
          <span><CloudIcon /> Third party appears to hold the key</span>
          <span><ShareIcon kind="provider" /> Key shared with other domains</span>
          <span><ShareIcon kind="unexplained" /> Shared, unexplained</span>
        </p>
        <div className="rows">
          <div className="row head" role="row">
            <span><Heading label="Key" info="A green key means at least one DKIM public key was found in DNS for this domain, from a real email, the ZK Email archive, or common selector names. Grey means none was found, which does not prove none exists. The two-circle icon marks a key also published by another domain: within one organisation, by a provider across its customers, or unexplained." /></span>
            <span><Heading label="Name" info={forumGroups().find(item => item.group === group)?.source} /></span>
            <span><Heading label="Mail domain" info="The domain the organisation sends mail from, found on an official page or list. Shown only at confidence 0.98 or more. Click a row for its source and confidence." /></span>
            <span><Heading label="Key held by" info="Who appears to hold the private signing key, judged from where the published key points, such as a Microsoft or SendGrid record, or from known provider keys. Without a key, this shows the mail provider from the mail server and SPF records." /></span>
          </div>
          {members.flatMap(entity => {
            const domains = knownDomains(entity);
            if (domains.length === 0) {
              return [<div className="row unknown" key={entity.name}><span className="icon-slot" aria-label="Unknown">?</span><Name entity={entity} /><span className="muted">Unknown</span><span /></div>];
            }
            return domains.map(item => {
              const id = `${entity.name} ${item.domain}`;
              const share = domainShare(item);
              return (
                <div key={id}>
                  <button className="row" aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)}>
                    <span className="icon-slot"><KeyIcon found={item.keys.length > 0} />{share && <ShareIcon kind={share} />}</span>
                    <Name entity={entity} />
                    <span className="row-domain">{item.domain}</span>
                    <span className="row-party"><ThirdParty known={item} /></span>
                  </button>
                  {open === id && <Details entity={entity} known={item} />}
                </div>
              );
            });
          })}
        </div>
      </section>
    </main>
  );
}
