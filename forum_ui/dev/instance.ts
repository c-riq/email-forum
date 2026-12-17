import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ForumConfig } from '../src/config';
import type { RegistryEntity } from '../src/registry';

// The files of an instance that are deployed next to the UI under forum/.
export const INSTANCE_FILES = ['forum.json', 'registry.json', 'logo.png'];

// Real instances live in config/instances/, a separate private repo. The
// example instance in examples/ ships with the software, for development and tests.
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SEARCH = [`${ROOT}config/instances/`, `${ROOT}examples/`];

// FORUM picks the instance for `npm run dev`, the example by default.
export const instanceId = () => process.env.FORUM ?? 'example';

export function instanceDir(id = instanceId()) {
  const dir = SEARCH.map(base => `${base}${id}/`).find(existsSync);
  if (!dir) throw new Error(`No instance ${id} in config/instances/ or examples/`);
  return dir;
}

export const instanceIds = () => SEARCH.filter(existsSync).flatMap(base =>
  readdirSync(base).filter(id => INSTANCE_FILES.every(name => existsSync(`${base}${id}/${name}`))));

export function readInstance(id = instanceId()): { forum: ForumConfig; registry: RegistryEntity[] } {
  const read = (name: string) => JSON.parse(readFileSync(instanceDir(id) + name, 'utf8'));
  return { forum: read('forum.json'), registry: read('registry.json') };
}
