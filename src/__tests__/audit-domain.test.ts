/**
 * The audit site is audit.raivanglobal.com; raivanglobal.com is the public website.
 * These pin every address so one cannot silently drift back.
 */
import fs from 'fs';
import path from 'path';

import { SECURITY_HEADERS } from '@/config/security';
import { APP } from '@/config/strings';
import { WEBSITE } from '@/config/website';

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf-8');
const AUDIT_HOST = 'audit.raivanglobal.com';

const mockSend = jest.fn().mockResolvedValue({ data: { id: 'm1' }, error: null });
jest.mock('resend', () => ({ Resend: jest.fn(() => ({ emails: { send: mockSend } })) }));
jest.mock('@/lib/secrets', () => ({ getSecret: jest.fn().mockResolvedValue('re_test') }));

describe('site address', () => {
  it('APP.URL is the audit subdomain', () => {
    expect(APP.URL).toBe(`https://${AUDIT_HOST}`);
  });

  it('the server env example names both sites, with the website switched off', () => {
    const example = read('.env.docker.example');
    expect(example).toContain(`SITE_DOMAIN=${AUDIT_HOST}\n`);
    expect(example).toContain(`NEXTAUTH_URL=${APP.URL}\n`);
    expect(example).toContain(`WEBSITE_DOMAIN=${new URL(WEBSITE.ORIGINS[0]).host}\n`);
    expect(example).toContain('WEBSITE_MODE=redirect\n');
    expect(example).toContain('ENQUIRY_TO=\n');
  });

  it('compose refuses to start Caddy without the website domain, and mounts the kill switch', () => {
    const compose = read('docker-compose.prod.yml');
    expect(compose).toMatch(/WEBSITE_DOMAIN: \$\{WEBSITE_DOMAIN:\?/);
    expect(compose).toContain('./deploy/retired-domain:/srv/retired:ro');
  });

  it('compose keeps the website off unless told otherwise, and mounts its files read-only', () => {
    const compose = read('docker-compose.prod.yml');
    expect(compose).toContain('WEBSITE_MODE: ${WEBSITE_MODE:-redirect}');
    // The folder, not `current`: Docker would pin the link to one version.
    expect(compose).toContain('- ../website:/srv/website:ro\n');
  });

  it('publishes nothing but 80 and 443 to the internet; the preview stays on the server', () => {
    const published = [
      ...read('docker-compose.prod.yml').matchAll(/^ {6}- '([\d.:]+(?:\/udp)?)'$/gm),
    ];
    expect(published.map((match) => match[1])).toEqual([
      '80:80',
      '443:443',
      '443:443/udp',
      '127.0.0.1:8081:8081',
    ]);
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

  it('covers the website domain and its www', () => {
    expect(caddyfile).toContain('\n{$WEBSITE_DOMAIN} {');
    expect(caddyfile).toContain('\nwww.{$WEBSITE_DOMAIN} {');
  });
});
