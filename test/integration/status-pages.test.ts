import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, resetState, type TestContext } from '../helpers.js';

describe('status pages', () => {
  let ctx: TestContext;
  let token: string;
  let apiId: string;
  let webId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await ctx.close();
  });

  const signUp = async (email: string) => {
    const credentials = { email, password: 'correct-horse-battery' };
    await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: credentials });
    const login = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: credentials,
    });
    return login.json<{ accessToken: string }>().accessToken;
  };

  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
    as = token,
  ) =>
    ctx.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { authorization: `Bearer ${as}` },
      ...(payload && { payload }),
    });

  beforeEach(async () => {
    await resetState(ctx);
    token = await signUp('owner@example.com');
    const createMonitor = async (name: string) =>
      (
        await call('POST', '/monitors', { name, url: 'https://secret-internal-name.example.com' })
      ).json<{ id: string }>().id;
    apiId = await createMonitor('Public API');
    webId = await createMonitor('Website');
  });

  const createPage = (body: object = {}) =>
    call('POST', '/status-pages', {
      slug: 'acme',
      title: 'Acme status',
      monitorIds: [webId, apiId],
      ...body,
    });

  it('creates a page and keeps the monitor order', async () => {
    const res = await createPage();
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ slug: 'acme', monitorIds: [webId, apiId] });
  });

  it('rejects a taken slug and a badly formatted one', async () => {
    await createPage();
    expect((await createPage()).statusCode).toBe(409);
    expect((await createPage({ slug: 'Not Valid!' })).statusCode).toBe(400);
  });

  it("refuses to show someone else's monitor", async () => {
    const other = await signUp('other@example.com');
    const res = await call(
      'POST',
      '/status-pages',
      { slug: 'sneaky', title: 'Sneaky', monitorIds: [apiId] },
      other,
    );
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: 'unknown_monitors' });
  });
});
