import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const nodeTestShimPath = path.resolve(rootDir, 'src/test/nodeTestVitestShim.ts');

export default defineConfig({
  plugins: [
    {
      name: 'kuroji-glsl-raw-loader',
      enforce: 'pre',
      load(id) {
        if (!id.endsWith('.glsl')) return null;
        const source = fs.readFileSync(id, 'utf8');
        return `export default ${JSON.stringify(source)};`;
      },
    },
    {
      name: 'kuroji-node-test-to-vitest-shim',
      enforce: 'pre',
      transform(code, id) {
        if (!id.endsWith('.test.ts')) return null;
        if (!code.includes('node:test')) return null;
        return {
          code: code.replace(/(['"])node:test\1/g, JSON.stringify(nodeTestShimPath)),
          map: null,
        };
      },
    },
  ],
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['node_modules/**', '.next/**'],
  },
});
