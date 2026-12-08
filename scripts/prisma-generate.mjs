// Runs `prisma generate` only when the schema changed since the client was last generated.
// Regenerating every build fails on Windows while the API or worker is running (the query engine DLL
// is locked), which would break `npm test` / `npm run typecheck` next to `npm run dev`.
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const schema = 'packages/core/prisma/schema.prisma';
const clientDir = 'node_modules/.prisma/client';
const stamp = `${clientDir}/.fena-schema-hash`; // hash of the schema the client was generated from

const hash = createHash('sha256')
  .update(readFileSync(schema, 'utf8').replace(/\r\n/g, '\n'))
  .digest('hex');

if (
  existsSync(`${clientDir}/schema.prisma`) && // absent in the placeholder client npm install may leave
  existsSync(stamp) &&
  readFileSync(stamp, 'utf8') === hash
) {
  console.log('Prisma client is up to date');
} else {
  execSync('npm -w @fena/core run db:generate', { stdio: 'inherit' });
  writeFileSync(stamp, hash);
}
