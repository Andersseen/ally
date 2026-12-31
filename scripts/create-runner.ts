import { createHash, randomBytes } from 'node:crypto';

/**
 * Makes the token of a new external runner: `pnpm runner:create mac-mini`.
 *
 * It only prints. The token is shown once; the database gets a hash of it.
 */
const id = process.argv[2] ?? '';
if (!/^[a-z0-9-]{1,40}$/.test(id)) {
  console.error('Usage: pnpm runner:create <name>   (lowercase letters, digits and dashes)');
  process.exit(1);
}

const secret = randomBytes(32).toString('base64url');
const hash = createHash('sha256').update(secret).digest('hex');
const sql = (statement: string): string =>
  `pnpm --dir apps/worker exec wrangler d1 execute ally-audits --remote \\\n  --command "${statement}"`;

console.log(`1. Let it in:

${sql(`INSERT INTO runners (id, secret_hash, created_at) VALUES ('${id}', '${hash}', '${new Date().toISOString()}')`)}

2. Put this in the .env next to compose.yaml, on the machine that will run it. It is not shown again:

ALLY_RUNNER_SECRET=${id}.${secret}

To shut it out later, without touching the others:

${sql(`UPDATE runners SET revoked_at = datetime('now') WHERE id = '${id}'`)}`);
