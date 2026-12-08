import { execSync } from 'node:child_process';
import path from 'node:path';

/**
 * Vitest global setup for integration tests: brings the test database schema up to date
 * with the same migrations production uses (never `db push`).
 */
export default function setup(): void {
  const url = process.env.TEST_DATABASE_URL ?? 'postgresql://fena:fena@localhost:5433/fena_test';
  execSync('npx prisma migrate deploy', {
    cwd: path.resolve(__dirname, '../packages/core'),
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'inherit',
  });
}
