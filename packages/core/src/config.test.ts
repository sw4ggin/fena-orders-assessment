import { describe, expect, it } from 'vitest';
import { loadConfig } from './config';

const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db' };

describe('loadConfig: dev endpoints flag', () => {
  it.each([
    [{}, true],
    [{ NODE_ENV: 'development' }, true],
    [{ NODE_ENV: 'production' }, false],
    [{ NODE_ENV: 'production', ENABLE_DEV_ENDPOINTS: 'true' }, true],
    [{ ENABLE_DEV_ENDPOINTS: 'false' }, false],
  ])('%o → enabled %s', (env, enabled) => {
    expect(loadConfig({ ...base, ...env }).devEndpointsEnabled).toBe(enabled);
  });

  it('rejects anything but true/false', () => {
    expect(() => loadConfig({ ...base, ENABLE_DEV_ENDPOINTS: 'yes' })).toThrow(
      /ENABLE_DEV_ENDPOINTS/,
    );
  });
});
