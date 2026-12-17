// Domains below this stay in an instance's registry, but count as unknown
// everywhere: the forum does not show their mail and the webhook does not publish it.
export const HIGH_CONFIDENCE = 0.98;

// The part of a registry entity that decides who may publish.
export interface SenderEntity {
  name: string;
  representatives?: { email: string }[];
  domains: { domain: string; confidence: number }[];
}

// The signing domains and representative addresses whose statements the
// webhook publishes. A representative counts only for an entity with a known
// domain. An entity that names representatives publishes through them alone,
// so its domains are left out.
export function allowedSenders(registry: SenderEntity[]) {
  const domains = new Set<string>();
  const representatives = new Set<string>();
  for (const entity of registry) {
    const known = entity.domains.filter(({ confidence }) => confidence >= HIGH_CONFIDENCE);
    if (known.length === 0) continue;
    for (const { email } of entity.representatives ?? []) representatives.add(email.toLowerCase());
    if (entity.representatives?.length) continue;
    for (const { domain } of known) domains.add(domain);
  }
  return { domains, representatives };
}
