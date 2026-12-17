import { configure } from './config';
import type { ForumConfig } from './config';
import { setRegistry } from './registry';
import type { RegistryEntity } from './registry';

// Instance data is deployed next to the UI, so one build serves every forum.
export const INSTANCE_URL = './forum';
export const LOGO = `${INSTANCE_URL}/logo.png`;

export function setInstance(forum: ForumConfig, registry: RegistryEntity[]) {
  configure(forum);
  setRegistry(registry);
}

async function fetchJson<T>(name: string): Promise<T> {
  const response = await fetch(`${INSTANCE_URL}/${name}`);
  if (!response.ok) throw new Error(`Loading ${name} failed: HTTP ${response.status}`);
  return response.json();
}

export async function loadInstance() {
  const [forum, registry] = await Promise.all([fetchJson<ForumConfig>('forum.json'), fetchJson<RegistryEntity[]>('registry.json')]);
  setInstance(forum, registry);
  document.title = forum.title;
  if (forum.theme) {
    const root = document.documentElement.style;
    root.setProperty('--accent', forum.theme.accent);
    root.setProperty('--accent-dark', forum.theme.accentDark);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', forum.theme.accent);
  }
}
