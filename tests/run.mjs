// `npm test`: starts the test server once (port 4329, its own database in .wrangler/test-state), runs every test
// file one after another against it, then stops it. Extra arguments pass through to `node --test`
// (e.g. `npm test -- tests/students-add.test.mjs`).
import { spawnSync } from 'node:child_process';
import { startServer, stopServer, ROOT } from './helpers/local.mjs';

await startServer();
const files = process.argv.slice(2);
const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...(files.length ? files : ['tests/**/*.test.mjs'])], { cwd: ROOT, stdio: 'inherit' });
stopServer();
process.exit(r.status ?? 1);
