/**
 * Integration, real Caddy, WEBSITE_MODE=redirect: until the public website is
 * switched on (and after switching it off again) raivanglobal.com sends everyone
 * to the audit site, as before.
 * Run with: CADDY_BIN=/path/to/caddy pnpm exec jest caddy
 */
import { CADDY, SITE, WEBSITE, startCaddy } from './helpers/caddy';

const run = CADDY ? describe : describe.skip;

run('Caddyfile, website switched off', () => {
  jest.setTimeout(60_000);
  let caddy: Awaited<ReturnType<typeof startCaddy>>;
  beforeAll(async () => {
    caddy = await startCaddy('redirect', 18080, '/nonexistent');
  });
  afterAll(() => caddy?.stop());

  it('serves the app on the audit address', async () => {
    const res = await caddy.request(SITE, '/pricing');
    expect(res.status).toBe(200);
    expect(res.body).toContain('GET /pricing');
  });

  it.each([WEBSITE, `www.${WEBSITE}`])(
    'redirects %s temporarily, keeping path and query',
    async (host) => {
      const res = await caddy.request(host, '/report/abc/summary?x=1');
      expect(res.status).toBe(307);
      expect(res.headers.location).toBe(`https://${SITE}/report/abc/summary?x=1`);
      expect(res.headers['strict-transport-security']).toBe('max-age=63072000; includeSubDomains');
      expect(res.headers['clear-site-data']).toBe('"storage"');
    },
  );

  it.each([WEBSITE, `www.${WEBSITE}`])('serves the kill-switch worker on %s', async (host) => {
    const res = await caddy.request(host, '/sw.js');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/javascript/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toContain('unregister');
  });

  it('still delivers payment webhooks sent to the old address', async () => {
    const res = await caddy.request(WEBSITE, '/api/webhooks/razorpay', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(res.body).toContain('POST /api/webhooks/razorpay');
  });

  it('never tells the audit site itself to clear storage', async () => {
    const res = await caddy.request(SITE, '/');
    expect(res.headers['clear-site-data']).toBeUndefined();
  });

  it('upgrades plain HTTP on the same host (Caddy default)', async () => {
    const res = await caddy.request(WEBSITE, '/a', { secure: false });
    expect(res.headers.location).toBe(`https://${WEBSITE}/a`);
  });
});
