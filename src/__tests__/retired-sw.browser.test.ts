/**
 * Integration, real Chromium: visitors who have the old service worker end up
 * with no worker or caches on the old domain, whether they return while it
 * redirects or only after another site has taken it over.
 * Run with: RUN_BROWSER_TESTS=1 npx jest retired-sw.browser
 */
import type { Page } from '@playwright/test';
import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import path from 'path';

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf-8');
const run = process.env.RUN_BROWSER_TESTS ? describe : describe.skip;

// The exact header deploy/Caddyfile puts on the redirect.
const CLEAR_SITE_DATA = read('deploy/Caddyfile').match(/Clear-Site-Data `([^`]+)`/)?.[1] ?? '';
// ... and on the website that took the domain over. Its `worker-src 'none'` must
// not stop browsers from updating the old worker to the kill switch.
const WEBSITE_CSP = read('deploy/Caddyfile').match(/Content-Security-Policy "([^"]+)"/)?.[1] ?? '';

type Phase = 'old' | 'redirecting' | 'newSite';

function serve(handler: http.RequestListener) {
  const server = http.createServer(handler).listen(0);
  return new Promise<{ url: string; close: () => void }>((resolve) =>
    server.on('listening', () =>
      resolve({
        url: `http://localhost:${(server.address() as AddressInfo).port}`,
        close: () => {
          server.closeAllConnections();
          server.close();
        },
      }),
    ),
  );
}

const html = (res: http.ServerResponse, title: string) =>
  res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>${title}</title>`);

const leftBehind = (page: Page) =>
  page.evaluate(async () => ({
    workers: (await navigator.serviceWorker.getRegistrations()).length,
    caches: await caches.keys(),
  }));

run('old service worker retirement (browser)', () => {
  jest.setTimeout(60_000);

  async function visitor(
    scenario: (page: Page, apex: string, audit: string, move: (p: Phase) => void) => Promise<void>,
  ) {
    const { chromium } = await import('@playwright/test');
    let phase: Phase = 'old';
    const audit = await serve((_req, res) => html(res, 'audit'));
    const apex = await serve((req, res) => {
      if (req.url === '/sw.js') {
        const file = phase === 'old' ? 'public/sw.js' : 'deploy/retired-domain/sw.js';
        res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
        res.end(read(file));
      } else if (phase === 'redirecting') {
        const location = `${audit.url}${req.url}`;
        res.writeHead(307, { location, 'clear-site-data': CLEAR_SITE_DATA }).end();
      } else {
        if (phase === 'newSite') res.setHeader('content-security-policy', WEBSITE_CSP);
        html(res, phase);
      }
    });
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(apex.url);
      await page.evaluate(async () => {
        await navigator.serviceWorker.register('/sw.js');
        await navigator.serviceWorker.ready;
      });
      expect((await leftBehind(page)).workers).toBe(1);
      await scenario(page, apex.url, audit.url, (next) => (phase = next));
    } finally {
      await browser.close();
      apex.close();
      audit.close();
    }
  }

  it('one redirected visit reaches the new address and removes the worker', async () => {
    await visitor(async (page, apex, audit, move) => {
      move('redirecting');
      await page.goto(`${apex}/pricing`);
      expect(page.url()).toBe(`${audit}/pricing`);

      move('newSite');
      await page.goto(apex);
      expect(await leftBehind(page)).toEqual({ workers: 0, caches: [] });
    });
  });

  it('a visitor who only returns after the takeover gets the kill switch', async () => {
    await visitor(async (page, apex, _audit, move) => {
      move('newSite');
      await page.goto(apex);
      // The browser updates the worker in the background, then it reloads the tab.
      await page.waitForTimeout(4000);
      await page.goto(apex);
      expect(await leftBehind(page)).toEqual({ workers: 0, caches: [] });
    });
  });
});
