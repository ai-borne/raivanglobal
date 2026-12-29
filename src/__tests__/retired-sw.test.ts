/** The worker served on the old domain must remove the old one and itself. */
import fs from 'fs';
import path from 'path';
import vm from 'vm';

const SOURCE = fs.readFileSync(
  path.join(process.cwd(), 'deploy', 'retired-domain', 'sw.js'),
  'utf-8',
);

function load() {
  const listeners: Record<string, (event: unknown) => void> = {};
  const client = { url: 'https://raivanglobal.com/pricing', navigate: jest.fn() };
  const deleted: string[] = [];
  const caches = {
    keys: jest.fn().mockResolvedValue(['raivan-v4', 'raivan-v3', 'new-site-v1']),
    delete: jest.fn(async (key: string) => deleted.push(key)),
  };
  const self = {
    addEventListener: (type: string, fn: (event: unknown) => void) => (listeners[type] = fn),
    skipWaiting: jest.fn().mockResolvedValue(undefined),
    registration: { unregister: jest.fn().mockResolvedValue(true) },
    clients: { matchAll: jest.fn().mockResolvedValue([client]) },
  };
  vm.runInNewContext(SOURCE, { self, caches, Promise });
  const fire = async (type: string) => {
    let done: Promise<unknown> = Promise.resolve();
    listeners[type]({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  };
  return { listeners, self, client, deleted, fire };
}

describe('retired-domain service worker', () => {
  it('takes over at once instead of waiting for tabs to close', async () => {
    const sw = load();
    await sw.fire('install');
    expect(sw.self.skipWaiting).toHaveBeenCalled();
  });

  it('deletes only our caches, unregisters, and reloads open tabs', async () => {
    const sw = load();
    await sw.fire('activate');
    expect(sw.deleted).toEqual(['raivan-v4', 'raivan-v3']);
    expect(sw.self.registration.unregister).toHaveBeenCalled();
    expect(sw.client.navigate).toHaveBeenCalledWith(sw.client.url);
  });

  it('never intercepts requests', () => {
    expect(load().listeners.fetch).toBeUndefined();
  });
});
