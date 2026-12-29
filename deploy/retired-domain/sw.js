/**
 * Kill-switch service worker, served as /sw.js on a domain the app has LEFT
 * (deploy/Caddyfile). Browsers never follow a redirect when updating a worker,
 * so the old one stays installed until this replaces it. It deletes our caches,
 * removes itself and reloads open tabs, which then follow the normal redirect.
 *
 * Whatever site takes over that domain should keep serving this file at /sw.js
 * for a few months, for visitors who have not been back yet.
 */

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('raivan-')).map((k) => caches.delete(k)));
      await self.registration.unregister();
      const tabs = await self.clients.matchAll({ type: 'window' });
      await Promise.all(tabs.map((tab) => tab.navigate(tab.url)));
    })(),
  );
});
