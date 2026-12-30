/**
 * Integration: runs the real deploy/website_sync.py against a local stand-in for
 * GitHub, with good, broken and hostile builds.
 */
import { execFile, execFileSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';

const SCRIPT = path.join(process.cwd(), 'deploy', 'website_sync.py');
const sha = (letter: string) => letter.repeat(40);

type Entry = { name: string; body?: string; type?: string; link?: string; size?: number };
const page = (text: string): Entry[] => [
  { name: 'site/index.html', body: text },
  { name: 'site/assets/app.js', body: 'x' },
];

/** Builds a .tar.gz exactly as described, including shapes tar tools refuse to make. */
function archive(entries: Entry[]): Buffer {
  const build = `
import io, json, sys, tarfile
out = io.BytesIO()
with tarfile.open(fileobj=out, mode="w:gz") as tar:
    for e in json.load(sys.stdin):
        info = tarfile.TarInfo(e["name"])
        body = b"0" * e["size"] if "size" in e else e.get("body", "").encode()
        info.type = getattr(tarfile, e.get("type", "REGTYPE"))
        info.linkname = e.get("link", "")
        info.mode = 0o600
        info.size = len(body) if info.isreg() else 0
        tar.addfile(info, io.BytesIO(body))
sys.stdout.buffer.write(out.getvalue())`;
  return execFileSync('python3', ['-I', '-c', build], { input: JSON.stringify(entries) });
}

describe('website_sync.py', () => {
  let server: http.Server;
  let base: string;
  let dir: string;
  let published: string;
  let reply: { status: number; body: Buffer };
  let downloads: number;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url?.includes('/info/refs')) {
        res.setHeader('content-type', 'text/plain');
        res.end(published && `${published}\trefs/heads/published\n`);
      } else if (req.url?.startsWith('/archive/')) {
        downloads += 1;
        res.writeHead(reply.status).end(reply.body);
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'website-'));
    downloads = 0;
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  function run(args: string[] = [], env: Record<string, string> = {}) {
    return new Promise<{ code: number; out: string }>((resolve) => {
      execFile(
        'python3',
        ['-I', SCRIPT, ...args],
        {
          env: {
            ...process.env,
            WEBSITE_REPO_URL: `${base}/repo.git`,
            WEBSITE_ARCHIVE_URL: `${base}/archive`,
            WEBSITE_DIR: dir,
            ...env,
          },
        },
        (error, stdout, stderr) =>
          resolve({ code: error ? Number(error.code) : 0, out: stdout + stderr }),
      );
    });
  }
  function publish(letter: string, entries: Entry[] | Buffer = page(letter), status = 200) {
    published = letter && sha(letter);
    reply = { status, body: Buffer.isBuffer(entries) ? entries : archive(entries) };
  }
  const live = () => fs.readFileSync(path.join(dir, 'current', 'index.html'), 'utf-8');
  const versions = () => fs.readdirSync(path.join(dir, 'releases')).sort();

  it('installs a new build, readable by the web server and by nobody writable', async () => {
    publish('a');
    expect(await run()).toMatchObject({ code: 0 });
    expect(live()).toBe('a');
    const mode = (p: string) => fs.statSync(path.join(dir, 'current', p)).mode & 0o777;
    expect([mode('.'), mode('assets'), mode('index.html')]).toEqual([0o755, 0o755, 0o644]);
  });

  it('swaps by replacing one relative link, which also works inside the container', async () => {
    publish('a');
    await run();
    const link = fs.readlinkSync(path.join(dir, 'current'));
    expect(link).toMatch(/^releases\/[0-9TZ]+-a{12}$/);
    publish('b');
    await run();
    expect(live()).toBe('b');
    expect(fs.existsSync(path.join(dir, link))).toBe(true);
  });

  it('does nothing, silently, when nothing new was published', async () => {
    publish('a');
    await run();
    expect(await run()).toEqual({ code: 0, out: '' });
    expect(downloads).toBe(1);
  });

  it('keeps only the newest five versions', async () => {
    for (const letter of ['a', 'b', 'c', 'd', 'e', 'f', '1']) {
      publish(letter);
      await run();
    }
    expect(versions().map((v) => v.slice(-1))).toEqual(['c', 'd', 'e', 'f', '1']);
  });

  describe('keeps the current site when', () => {
    beforeEach(async () => {
      publish('a', page('good'));
      await run();
    });

    const top = { name: 'site/index.html', body: 'bad' };
    it.each<[string, Entry[] | Buffer]>([
      ['index.html is missing', [{ name: 'site/other.html', body: 'x' }]],
      ['index.html is empty', [{ name: 'site/index.html', body: '' }]],
      ['a link points outside', [top, { name: 'site/x', type: 'SYMTYPE', link: '/etc/passwd' }]],
      ['a hard link is used', [top, { name: 'site/x', type: 'LNKTYPE', link: 'site/index.html' }]],
      ['a device file is inside', [top, { name: 'site/x', type: 'CHRTYPE' }]],
      ['a path climbs out', [top, { name: 'site/../../evil', body: 'x' }]],
      ['a path is absolute', [top, { name: '/evil', body: 'x' }]],
      ['a second top folder appears', [top, { name: 'other/evil', body: 'x' }]],
      ['a hidden file is inside', [top, { name: 'site/.well-known/acme', body: 'x' }]],
      ['a file appears twice', [top, top]],
      ['the archive is damaged', Buffer.from('not a gzip file')],
    ])('%s', async (_what, entries) => {
      publish('b', entries);
      const result = await run();
      expect(result.code).toBe(1);
      expect(result.out).toMatch(/refused/i);
      expect(live()).toBe('good');
      expect(versions()).toHaveLength(1);
      expect(fs.readdirSync(dir).filter((f) => f.startsWith('.staging'))).toEqual([]);
      expect(fs.existsSync(path.join(path.dirname(dir), 'evil'))).toBe(false);
    });

    it('the build is too large, even if it was tiny when compressed', async () => {
      publish('b', [top, { name: 'site/big', size: 3_000_000 }]);
      expect(reply.body.length).toBeLessThan(100_000);
      expect((await run([], { WEBSITE_MAX_BYTES: '1000000' })).out).toMatch(/too large/);
      expect(live()).toBe('good');
    });

    it('there are too many files', async () => {
      publish(
        'b',
        Array.from({ length: 2001 }, (_, i) => ({ name: `site/${i}`, body: '' })),
      );
      expect((await run()).out).toMatch(/too many/);
      expect(live()).toBe('good');
    });

    it('the download fails, and tries again next time', async () => {
      publish('b', page('b'), 500);
      expect((await run()).code).toBe(1);
      expect(live()).toBe('good');
      publish('b');
      expect((await run()).code).toBe(0);
      expect(live()).toBe('b');
    });

    it('the published branch does not exist', async () => {
      publish('');
      expect((await run()).code).toBe(1);
      expect(live()).toBe('good');
    });
  });

  it('downloads a refused build once, but keeps reporting it', async () => {
    publish('b', [{ name: 'site/other.html', body: 'x' }]);
    await run();
    const again = await run();
    expect(again.code).toBe(1);
    expect(again.out).toMatch(/index\.html/);
    expect(downloads).toBe(1);
  });

  it('goes back one version and stays there until told to resume', async () => {
    publish('a');
    await run();
    publish('b');
    await run();
    expect((await run(['rollback'])).code).toBe(0);
    expect(live()).toBe('a');

    publish('c');
    expect((await run()).code).toBe(0);
    expect(live()).toBe('a');

    expect((await run(['list'])).out).toMatch(/paused/i);
    expect((await run(['resume'])).code).toBe(0);
    expect(live()).toBe('c');
  });

  it('goes back to a named version, and refuses a name it does not have', async () => {
    for (const letter of ['a', 'b', 'c']) {
      publish(letter);
      await run();
    }
    await run(['rollback', versions()[0]]);
    expect(live()).toBe('a');
    expect((await run(['rollback', '../..'])).code).toBe(1);
    expect(live()).toBe('a');
  });

  it('never runs anything that was downloaded', () => {
    const code = fs.readFileSync(SCRIPT, 'utf-8');
    expect(code).not.toMatch(/\b(npm|pnpm|node|eval|exec|os\.system|shell=True)\b/);
    expect(code.match(/subprocess\.run\(/g)).toHaveLength(1);
    expect(code).toContain('["git", "ls-remote"');
  });
});
