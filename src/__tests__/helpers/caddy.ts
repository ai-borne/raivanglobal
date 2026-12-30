/**
 * Runs the real deploy/Caddyfile in a real Caddy (internal test certificates, a
 * stub in place of Next.js). Needs CADDY_BIN=/path/to/caddy.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import https from 'https';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';

export const CADDY = process.env.CADDY_BIN ?? '';
export const SITE = 'audit.example.test';
export const WEBSITE = 'example.test';
const repo = (...parts: string[]) => path.join(process.cwd(), ...parts);

export interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}
interface Options {
  method?: string;
  secure?: boolean;
  preview?: boolean;
  headers?: Record<string, string>;
}

/** `basePort`: different in each test file, because Jest runs files side by side. */
export async function startCaddy(mode: string, basePort: number, websiteDir: string) {
  const [httpPort, httpsPort, previewPort] = [basePort, basePort + 1, basePort + 2];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caddy-'));
  // Echoes what reached "Next.js", so tests can see which routes and headers got through.
  const upstream = http.createServer((req, res) => {
    const { cookie, authorization } = req.headers;
    res.setHeader('set-cookie', 'session=leak');
    res.end(JSON.stringify({ app: `${req.method} ${req.url}`, cookie, authorization }));
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));

  const config = [
    '{',
    '  admin off',
    '  local_certs',
    '  skip_install_trust',
    `  http_port ${httpPort}`,
    `  https_port ${httpsPort}`,
    '}',
    fs
      .readFileSync(repo('deploy', 'Caddyfile'), 'utf-8')
      .replaceAll('nextjs:3000', `127.0.0.1:${(upstream.address() as AddressInfo).port}`)
      .replaceAll('http://:8081', `http://:${previewPort}`)
      .replaceAll('/srv/website', websiteDir)
      .replaceAll('/srv/retired', repo('deploy', 'retired-domain')),
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'Caddyfile'), config);

  let log = '';
  const caddy = spawn(CADDY, ['run', '--config', path.join(dir, 'Caddyfile')], {
    env: {
      ...process.env,
      SITE_DOMAIN: SITE,
      WEBSITE_DOMAIN: WEBSITE,
      WEBSITE_MODE: mode,
      XDG_DATA_HOME: dir,
      XDG_CONFIG_HOME: dir,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  caddy.stderr.on('data', (chunk) => (log += chunk));

  function request(host: string, url: string, options: Options = {}): Promise<Reply> {
    const { method = 'GET', secure = true, preview = false, headers = {} } = options;
    const tls = secure && !preview;
    const settings = {
      host: '127.0.0.1',
      port: preview ? previewPort : tls ? httpsPort : httpPort,
      path: url,
      method,
      headers: { host, ...headers },
      ...(tls ? { servername: host, rejectUnauthorized: false } : {}), // Caddy's throwaway CA
    };
    return new Promise((resolve, reject) => {
      const req = (tls ? https : http).request(settings, (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      });
      req.on('error', reject).end();
    });
  }

  function stop() {
    caddy.kill();
    upstream.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  for (let i = 0; i < 100 && caddy.exitCode === null; i += 1) {
    try {
      await request(SITE, '/');
      await request(WEBSITE, '/');
      return { request, stop, previewUrl: `http://localhost:${previewPort}` };
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  stop();
  throw new Error(`Caddy did not start:\n${log.slice(-2000)}`);
}
