import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkStatsHourly, monitors } from '../../src/db/schema.js';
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

  it('serves public JSON without login and without monitor URLs', async () => {
    await createPage();
    await ctx.db.update(monitors).set({ lastStatus: 'up' }).where(eq(monitors.id, webId));
    await ctx.db.update(monitors).set({ lastStatus: 'down' }).where(eq(monitors.id, apiId));
    await ctx.db.insert(checkStatsHourly).values({
      monitorId: webId,
      hour: new Date(Date.now() - 3600 * 1000),
      total: 200,
      failures: 1,
    });

    const res = await ctx.app.inject({ method: 'GET', url: '/status/acme' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=30');
    expect(res.json()).toMatchObject({
      title: 'Acme status',
      overall: 'degraded',
      monitors: [
        { name: 'Website', status: 'up', uptime24h: 99.5, uptime30d: 99.5 },
        { name: 'Public API', status: 'down', uptime24h: null },
      ],
    });
    expect(res.body).not.toContain('secret-internal-name');
  });

  it('renders HTML for browsers and escapes the title', async () => {
    await createPage({ title: '<Acme & Co>' });
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/status/acme',
      headers: { accept: 'text/html' },
    });
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body).toContain('<h1>&lt;Acme &amp; Co&gt;</h1>');
    expect(res.body).toContain('Website');
  });

  it('caches the public page and clears the cache when the page changes', async () => {
    const id = (await createPage()).json<{ id: string }>().id;
    await ctx.app.inject({ method: 'GET', url: '/status/acme' });

    // A status change alone is served from cache for up to 30 s...
    await ctx.db.update(monitors).set({ lastStatus: 'down' }).where(eq(monitors.id, webId));
    const cached = await ctx.app.inject({ method: 'GET', url: '/status/acme' });
    expect(cached.json<{ overall: string }>().overall).toBe('unknown');

    // ...but editing the page drops the cache immediately.
    await call('PATCH', `/status-pages/${id}`, { title: 'Acme' });
    const fresh = await ctx.app.inject({ method: 'GET', url: '/status/acme' });
    expect(fresh.json()).toMatchObject({ title: 'Acme', overall: 'down' });
  });

  it('returns 404 for an unknown slug and after deletion', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/status/nope' })).statusCode).toBe(404);
    const id = (await createPage()).json<{ id: string }>().id;
    expect((await call('DELETE', `/status-pages/${id}`)).statusCode).toBe(204);
    expect((await ctx.app.inject({ method: 'GET', url: '/status/acme' })).statusCode).toBe(404);
  });
});
