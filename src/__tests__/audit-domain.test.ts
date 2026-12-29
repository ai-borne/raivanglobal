/**
 * The audit site moves to audit.raivanglobal.com; raivanglobal.com is handed to
 * a different site. These pin every address so one cannot silently drift back.
 */
import fs from 'fs';
import path from 'path';

import { SECURITY_HEADERS } from '@/config/security';
import { APP } from '@/config/strings';

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf-8');
const AUDIT_HOST = 'audit.raivanglobal.com';

const mockSend = jest.fn().mockResolvedValue({ data: { id: 'm1' }, error: null });
jest.mock('resend', () => ({ Resend: jest.fn(() => ({ emails: { send: mockSend } })) }));
jest.mock('@/lib/secrets', () => ({ getSecret: jest.fn().mockResolvedValue('re_test') }));

describe('site address', () => {
  it('APP.URL is the audit subdomain', () => {
    expect(APP.URL).toBe(`https://${AUDIT_HOST}`);
  });

  it('the server env example points the site at it and names the old domain', () => {
    const example = read('.env.docker.example');
    expect(example).toContain(`SITE_DOMAIN=${AUDIT_HOST}\n`);
    expect(example).toContain(`NEXTAUTH_URL=${APP.URL}\n`);
    expect(example).toContain('RETIRED_DOMAIN=raivanglobal.com\n');
  });

  it('compose refuses to start Caddy without the old domain, and mounts the kill switch', () => {
    const compose = read('docker-compose.prod.yml');
    expect(compose).toMatch(/RETIRED_DOMAIN: \$\{RETIRED_DOMAIN:\?/);
    expect(compose).toContain('./deploy/retired-domain:/srv/retired:ro');
  });

  it('CI points production at the audit site', () => {
    const ci = read('.github/workflows/ci-cd.yml');
    expect(ci).toContain(`url: ${APP.URL}\n`);
    expect(ci).not.toMatch(/https:\/\/raivanglobal\.com/);
  });
});

describe('email sender', () => {
  it('stays on the domain verified in Resend, not the website host', async () => {
    const { sendLeadEmail } = await import('@/lib/admin/email');
    await sendLeadEmail({ to: 'a@example.com', subject: 's', body: 'b' });
    expect(APP.SENDER_EMAIL).toBe('noreply@raivanglobal.com');
    expect(mockSend.mock.calls[0][0].from).toBe(`${APP.NAME} <${APP.SENDER_EMAIL}>`);
  });
});

describe('HSTS', () => {
  const hsts = SECURITY_HEADERS['Strict-Transport-Security'];

  it('does not ask for preload from a subdomain', () => {
    expect(hsts).toBe('max-age=63072000; includeSubDomains');
  });

  it('is the same on the old domain redirects, so returning browsers keep HTTPS', () => {
    expect(read('deploy/Caddyfile')).toContain(`Strict-Transport-Security "${hsts}"`);
  });
});

describe('Caddyfile', () => {
  const caddyfile = read('deploy/Caddyfile').replace(/^\s*#.*$/gm, '');

  it('never redirects permanently (browsers would remember it)', () => {
    expect(caddyfile).not.toMatch(/permanent|\b30[18]\b/);
    expect(caddyfile).toContain('redir https://{$SITE_DOMAIN}{uri} 307');
  });

  it('covers the old domain and its www', () => {
    expect(caddyfile).toContain('{$RETIRED_DOMAIN}, www.{$RETIRED_DOMAIN} {');
  });
});
