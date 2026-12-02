// While the shots are taken, the seeded machines that are online stay online: no runner process
// is behind them, so this writes the heartbeat a runner's beat writes (runner.last_heartbeat_at,
// which runnerIsOnline reads) every 10 s. Started by stack.sh after the seed; ends with it. (Copied from docs/mocks/macos-web-alignment/harness.)
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(join(dirname(fileURLToPath(import.meta.url)), '../../../../src/apiserver/package.json'));
const { Client } = require('pg');
const db = new Client({ connectionString: process.env.DATABASE_URL.replace(/\?.*$/, '') });
await db.connect();
for (;;) {
  await db.query(`UPDATE runner SET last_heartbeat_at = now() WHERE status = 'ONLINE'`);
  await new Promise((r) => setTimeout(r, 10_000));
}
