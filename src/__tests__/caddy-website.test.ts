/**
 * Integration, real Caddy, WEBSITE_MODE=live: raivanglobal.com serves the public
 * website's files and reaches nothing in the audit app except the enquiry form.
 * Run with: CADDY_BIN=/path/to/caddy pnpm exec jest caddy
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { SECURITY_HEADERS } from '@/config/security';
import { CADDY, SITE, WEBSITE, startCaddy } from './helpers/caddy';

const run = CADDY ? describe : describe.skip;
const www = `www.${WEBSITE}`;

/** Every page folder of the audit app: src/app without the api, route groups opened up. */
function appPages(dir = path.join(process.cwd(), 'src', 'app')): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !['api', '.well-known'].includes(entry.name))
    .flatMap(({ name }) => (name.startsWith('(') ? appPages(path.join(dir, name)) : [`/${name}`]));
}

run('Caddyfile, website live', () => {
  jest.setTimeout(60_000);
  let caddy: Awaited<ReturnType<typeof startCaddy>>;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'website-'));

  function release(name: string, text: string) {
    const root = path.join(dir, 'releases', name);
    const files: Record<string, string> = {
      'index.html': text,
      'assets/app-1234.js': 'code',
      // A website that tries to take over addresses that are not its own.
      'sw.js': 'website worker',
      'auth/signin/index.html': 'fake sign-in',
      'api/enquiry': 'website file',
    };
    for (const [file, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), body);
    }
    fs.symlinkSync(path.join('releases', name), path.join(dir, 'new'));
    fs.renameSync(path.join(dir, 'new'), path.join(dir, 'current'));
  }

  beforeAll(async () => {
    release('1', 'version 1');
    caddy = await startCaddy('live', 18090, dir);
  });
  afterAll(() => {
    caddy?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('serves the website, and picks up a new version without a restart', async () => {
    expect((await caddy.request(WEBSITE, '/')).body).toBe('version 1');
    release('2', 'version 2');
    expect((await caddy.request(WEBSITE, '/')).body).toBe('version 2');
  });

  it('leaves the audit site as it was', async () => {
    expect((await caddy.request(SITE, '/pricing')).body).toContain('GET /pricing');
  });

  it('redirects www to the main address, keeping path and query', async () => {
    const res = await caddy.request(www, '/a?b=1');
    expect(res.status).toBe(307);
    expect(res.headers.location).toBe(`https://${WEBSITE}/a?b=1`);
  });

  it.each(['/', '/missing'])('sets our security headers on %s', async (url) => {
    const { headers } = await caddy.request(WEBSITE, url);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect([name, headers[name.toLowerCase()]]).toEqual([name, value]);
    }
    const policy = headers['content-security-policy'] as string;
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'self';");
    expect(policy).toContain("worker-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toMatch(/https?:/);
    expect(headers.server).toBeUndefined();
  });

  it('lets browsers keep named assets, but always re-check the page', async () => {
    const cache = async (url: string) =>
      (await caddy.request(WEBSITE, url)).headers['cache-control'];
    expect(await cache('/assets/app-1234.js')).toBe('public, max-age=31536000, immutable');
    expect(await cache('/')).toBe('no-cache');
    // Otherwise a missing file would be remembered as missing for a year.
    expect(await cache('/assets/gone.js')).toBe('no-cache');
  });

  it.each([WEBSITE, www])('serves our kill-switch worker on %s, not the website one', async (h) => {
    expect((await caddy.request(h, '/sw.js')).body).toContain('unregister');
  });

  it.each(appPages())('sends old app links under %s to the audit site', async (page) => {
    for (const url of [page, `${page}/x?y=1`]) {
      const res = await caddy.request(WEBSITE, url);
      expect(res.status).toBe(307);
      expect(res.headers.location).toBe(`https://${SITE}${url}`);
    }
  });

  it('does not mistake similar website addresses for app links', async () => {
    expect((await caddy.request(WEBSITE, '/reporting')).status).toBe(404);
  });

  it('sends security.txt to the audit site, so reports always reach us', async () => {
    const res = await caddy.request(WEBSITE, '/.well-known/security.txt');
    expect(res.headers.location).toBe(`https://${SITE}/.well-known/security.txt`);
  });

  describe('what reaches the audit app', () => {
    const post = (url: string, headers = {}) =>
      caddy.request(WEBSITE, url, { method: 'POST', headers });

    it('the enquiry form, without cookies or credentials in either direction', async () => {
      const res = await post('/api/enquiry', { cookie: 'session=abc', authorization: 'Bearer x' });
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body)).toEqual({ app: 'POST /api/enquiry' });
      expect(res.headers['set-cookie']).toBeUndefined();
    });

    // Caddy tidies a path before matching it, but Next.js would see the original.
    it.each(['/api/newsletter/..%2fenquiry', '/api/enquiry?a=1', '/api//enquiry'])(
      'nothing but exactly that route for %s',
      async (url) => {
        const res = await post(url);
        if (res.status === 200) expect(JSON.parse(res.body).app).toBe('POST /api/enquiry');
        else expect(res.body).not.toContain('app');
      },
    );

    it('the payment webhook, until Razorpay is confirmed to use the audit address', async () => {
      expect((await post('/api/webhooks/razorpay')).body).toContain('POST /api/webhooks/razorpay');
    });

    it.each([
      ['GET', '/api/enquiry'],
      ['GET', '/api/health'],
      ['POST', '/api/report'],
      ['GET', '/api/user/profile'],
      ['POST', '/api/admin/users'],
      ['GET', '/api/auth/session'],
      ['POST', '/api/webhooks/other'],
      ['POST', '/api/enquiry/x'],
      ['GET', '/_next/static/x.js'],
    ])('not %s %s', async (method, url) => {
      const res = await caddy.request(WEBSITE, url, { method });
      expect(res.body).not.toContain('"app"');
    });
  });

  describe('private preview', () => {
    const preview = (url: string, method = 'GET') =>
      caddy.request('localhost', url, { preview: true, method });

    it('shows the same site and headers', async () => {
      const res = await preview('/');
      expect(res.body).toBe('version 2');
      expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    });

    it('delivers a test enquiry', async () => {
      expect((await preview('/api/enquiry', 'POST')).body).toContain('POST /api/enquiry');
    });
  });
});
