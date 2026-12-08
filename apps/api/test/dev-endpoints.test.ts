import request from 'supertest';
import { afterEach, expect, it } from 'vitest';
import { createTestApp } from './helpers';

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

it.each(['/api/dev/emails', '/api/dev/refunds'])(
  'in production %s does not exist unless ENABLE_DEV_ENDPOINTS=true',
  async (path) => {
    process.env.NODE_ENV = 'production';
    delete process.env.ENABLE_DEV_ENDPOINTS;
    const off = await createTestApp();
    const res = await request(off.getHttpServer()).get(path);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    await off.close();

    process.env.ENABLE_DEV_ENDPOINTS = 'true';
    const on = await createTestApp();
    expect((await request(on.getHttpServer()).get(path)).status).toBe(200);
    await on.close();
  },
);
