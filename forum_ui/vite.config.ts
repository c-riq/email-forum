import react from '@vitejs/plugin-react';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vitest/config';

// The files deploy.sh uploads next to the UI, as in dev/instance.ts.
const INSTANCE_FILES = ['forum.json', 'registry.json', 'logo.png'];
// FORUM picks the instance for `npm run dev`, the example by default. Real
// instances are in config/instances/, the example in examples/, as in dev/instance.ts.
const instanceDir = () => {
  const id = process.env.FORUM ?? 'example';
  return [`../config/instances/${id}/`, `../examples/${id}/`]
    .map(dir => fileURLToPath(new URL(dir, import.meta.url)))
    .find(existsSync) ?? '';
};

// Serves the instance data that deploy.sh uploads next to the UI.
function instanceData(): Plugin {
  return {
    name: 'instance-data',
    configureServer(server) {
      server.middlewares.use('/forum', (req, res, next) => {
        const name = req.url!.slice(1).split('?')[0];
        if (!INSTANCE_FILES.includes(name)) return next();
        res.setHeader('content-type', name.endsWith('.png') ? 'image/png' : 'application/json');
        res.end(readFileSync(instanceDir() + name));
      });
    }
  };
}

function mockBucket(): Plugin {
  return {
    name: 'mock-bucket',
    configureServer(server) {
      server.middlewares.use('/mock-bucket', async (req, res) => {
        const { handleMockBucket } = await server.ssrLoadModule('/dev/mockBucket.ts');
        await handleMockBucket(req, res);
      });
    }
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), instanceData(), ...(process.env.MOCK_BUCKET ? [mockBucket()] : [])],
  ssr: { noExternal: ['stated-protocol'] },
  test: {
    // Instances may bring tests for their own data.
    include: ['src/**/*.test.ts', '../config/instances/*/*.test.ts'],
    setupFiles: ['dev/testSetup.ts'],
    server: { deps: { inline: ['stated-protocol'] } }
  }
});
