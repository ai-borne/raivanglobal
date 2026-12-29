/**
 * pnpm is the only package manager. A half-finished switch is dangerous: overrides
 * left in package.json are ignored by pnpm, which would silently bring back the
 * vulnerable versions they replaced.
 */

import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

const path = (file: string) => join(process.cwd(), file);
const read = (file: string) => readFileSync(path(file), 'utf8');
const pkg = JSON.parse(read('package.json')) as Record<string, unknown>;
const workflow = read('.github/workflows/ci-cd.yml');
const dockerfile = read('Dockerfile.frontend');
const NPM_INSTALL = /(^|[^p])npm (ci|audit|prune|install(?! --global))\b/m;

describe('package manager', () => {
  it('pins an exact pnpm version that Dependabot supports', () => {
    expect(pkg.packageManager).toMatch(/^pnpm@12\.\d+\.\d+/);
  });

  it('has one lock file, pnpm’s', () => {
    expect(existsSync(path('pnpm-lock.yaml'))).toBe(true);
    expect(existsSync(path('package-lock.json'))).toBe(false);
  });

  it('declares forced versions where pnpm reads them', () => {
    expect(pkg).not.toHaveProperty('overrides');
    const settings = read('pnpm-workspace.yaml');
    for (const name of ['effect', 'mysql2', 'parse5']) {
      expect(settings).toMatch(new RegExp(`^ {2}${name}:`, 'm'));
    }
  });

  it('CI installs from the lock file and audits with pnpm', () => {
    expect(workflow).not.toMatch(NPM_INSTALL);
    expect(workflow).not.toMatch(/cache: npm/);
    expect(workflow).toMatch(/pnpm install --frozen-lockfile/);
    expect(workflow).toMatch(/pnpm audit --audit-level=high/);
  });

  it('the image installs from the lock file and drops development packages', () => {
    expect(dockerfile).not.toMatch(NPM_INSTALL);
    expect(dockerfile).toMatch(/COPY [^\n]*pnpm-lock\.yaml[^\n]*pnpm-workspace\.yaml/);
    expect(dockerfile).toMatch(/pnpm install --frozen-lockfile/);
    expect(dockerfile).toMatch(/pnpm prune --prod/);
  });

  it('the migrate service starts Prisma without npm’s npx', () => {
    expect(read('docker-compose.yml')).not.toMatch(/'npx'/);
  });

  // `pnpm prune --prod` removes development packages from the stage that runs migrations.
  it.each(['prisma', 'dotenv'])('%s is a production dependency (migrations need it)', (name) => {
    expect(pkg.dependencies).toHaveProperty([name]);
  });

  // Unlike npm, pnpm hands a bare `--` on to the script, and Jest then reads the
  // flags after it as file name patterns and finds no tests.
  it('CI passes script flags without npm’s `--` separator', () => {
    expect(workflow).not.toMatch(/pnpm (run )?[\w:]+ -- /);
  });
});
