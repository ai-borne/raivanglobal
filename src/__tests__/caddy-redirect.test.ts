/**
 * Integration, real Caddy running the real deploy/Caddyfile (internal test
 * certificates, a stub in place of Next.js).
 * Run with: CADDY_BIN=/path/to/caddy npx jest caddy-redirect
 */
import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import http from 'http';
import https from 'https';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';

const CADDY = process.env.CADDY_BIN ?? '';
const run = CADDY ? describe : describe.skip;
const [HTTP_PORT, HTTPS_PORT] = [18080, 18443];
const SITE = 'audit.example.test';
const OLD = 'example.test';

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function request(host: string, url: string, method = 'GET', secure = true): Promise<Reply> {
  const lib = secure ? https : http;
  const options = {
    host: '127.0.0.1',
    port: secure ? HTTPS_PORT : HTTP_PORT,
    path: url,
    method,
    servername: host,
    headers: { host },
    rejectUnauthorized: false, // Caddy's throwaway test CA
  };
  return new Promise((resolve, reject) => {
    const req = lib.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject).end();
  });
}

run('Caddyfile (real Caddy)', () => {
  jest.setTimeout(60_000);
  let caddy: ChildProcess;
  let upstream: http.Server;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caddy-'));

  beforeAll(async () => {
    upstream = http.createServer((req, res) => res.end(`app ${req.method} ${req.url}`)).listen(0);
    await new Promise((resolve) => upstream.on('listening', resolve));
    const port = (upstream.address() as AddressInfo).port;
    const real = fs.readFileSync(path.join(process.cwd(), 'deploy', 'Caddyfile'), 'utf-8');
    const config = [
      '{',
      '  admin off',
      '  local_certs',
      '  skip_install_trust',
      `  http_port ${HTTP_PORT}`,
      `  https_port ${HTTPS_PORT}`,
      '}',
      real
        .replaceAll('nextjs:3000', `127.0.0.1:${port}`)
        .replaceAll('/srv/retired', path.join(process.cwd(), 'deploy', 'retired-domain')),
    ].join('\n');
    fs.writeFileSync(path.join(dir, 'Caddyfile'), config);
    caddy = spawn(CADDY, ['run', '--config', path.join(dir, 'Caddyfile')], {
      env: {
        ...process.env,
        SITE_DOMAIN: SITE,
        RETIRED_DOMAIN: OLD,
        XDG_DATA_HOME: dir,
        XDG_CONFIG_HOME: dir,
      },
      stdio: 'ignore',
    });
    for (let i = 0; i < 100; i += 1) {
      try {
        await request(SITE, '/');
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    throw new Error('Caddy did not start');
  });

  afterAll(() => {
    caddy?.kill();
    upstream?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('serves the app on the audit address', async () => {
    await expect(request(SITE, '/pricing')).resolves.toMatchObject({
      status: 200,
      body: 'app GET /pricing',
    });
  });

  it.each([OLD, `www.${OLD}`])('redirects %s temporarily, keeping path and query', async (host) => {
    const res = await request(host, '/report/abc/summary?x=1');
    expect(res.status).toBe(307);
    expect(res.headers.location).toBe(`https://${SITE}/report/abc/summary?x=1`);
    expect(res.headers['strict-transport-security']).toBe('max-age=63072000; includeSubDomains');
    expect(res.headers['clear-site-data']).toBe('"storage"');
  });

  it.each([OLD, `www.${OLD}`])('serves the kill-switch worker on %s', async (host) => {
    const res = await request(host, '/sw.js');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/javascript/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toContain('unregister');
  });

  it('still delivers payment webhooks sent to the old address', async () => {
    await expect(request(OLD, '/api/webhooks/razorpay', 'POST')).resolves.toMatchObject({
      status: 200,
      body: 'app POST /api/webhooks/razorpay',
    });
  });

  it('never tells the audit site itself to clear storage', async () => {
    const res = await request(SITE, '/');
    expect(res.headers['clear-site-data']).toBeUndefined();
  });

  it('upgrades plain HTTP on the same host (Caddy default)', async () => {
    const res = await request(OLD, '/a', 'GET', false);
    expect(res.headers.location).toBe(`https://${OLD}/a`);
  });
});
