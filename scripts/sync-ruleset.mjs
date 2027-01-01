import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(root, 'docs/spec/ruleset.json');
const dst = resolve(root, 'packages/core/src/data/ruleset.json');
mkdirSync(dirname(dst), { recursive: true });
copyFileSync(src, dst);
console.log(`synced ruleset: docs/spec/ruleset.json -> packages/core/src/data/ruleset.json`);
