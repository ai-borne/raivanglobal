/**
 * After the move, the site on raivanglobal.com is "same-site" with the audit
 * site, so SameSite=Lax cookies ride along on its requests. Writes must come
 * from our own origin.
 */
import { NextRequest } from 'next/server';
import proxy from '@/proxy';

jest.mock('next-auth', () => ({
  __esModule: true,
  default: () => ({ auth: (handler: unknown) => handler }),
}));
jest.mock('@/lib/auth/config', () => ({ authConfig: {} }));
jest.mock('@/lib/rate-limit', () => ({
  checkRateLimit: jest.fn().mockResolvedValue({ allowed: true, resetMs: 0 }),
}));

const OWN = 'audit.raivanglobal.com';

async function send(method: string, headers: Record<string, string>, path = '/api/consent') {
  const req = new NextRequest(`https://${OWN}${path}`, {
    method,
    headers: { host: OWN, ...headers },
  });
  const res = await (proxy as unknown as (r: NextRequest) => Promise<Response>)(req);
  return res.status;
}

describe('cross-origin writes to /api', () => {
  it.each([
    ['the sibling site', { 'sec-fetch-site': 'same-site' }],
    ['another website', { 'sec-fetch-site': 'cross-site' }],
    ['an old browser on the sibling site', { origin: 'https://raivanglobal.com' }],
    ['a sandboxed frame', { origin: 'null' }],
  ])('refuses a POST from %s', async (_who, headers) => {
    await expect(send('POST', headers)).resolves.toBe(403);
  });

  it.each(['PUT', 'PATCH', 'DELETE'])('refuses a cross-site %s', async (method) => {
    await expect(send(method, { 'sec-fetch-site': 'same-site' })).resolves.toBe(403);
  });

  it.each([
    ['our own pages', { 'sec-fetch-site': 'same-origin' }],
    ['our own pages in an old browser', { origin: `https://${OWN}` }],
    ['a server such as the Razorpay webhook', {}],
  ])('allows a POST from %s', async (_who, headers) => {
    await expect(send('POST', headers)).resolves.toBe(200);
  });

  it('leaves reads alone, so links from other sites keep working', async () => {
    await expect(send('GET', { 'sec-fetch-site': 'cross-site' })).resolves.toBe(200);
  });
});
