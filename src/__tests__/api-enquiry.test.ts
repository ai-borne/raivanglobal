/**
 * POST /api/enquiry: the consultation form on raivanglobal.com. Same behaviour as
 * the website's old Vercel function, plus a strict origin list and rate limits.
 */
import { NextRequest } from 'next/server';
import { RATE_LIMITS } from '@/config/security';
import { ENQUIRY, WEBSITE } from '@/config/website';

const mockSend = jest.fn();
const mockError = jest.fn();
const mockLimit = jest.fn();
jest.mock('resend', () => ({ Resend: jest.fn(() => ({ emails: { send: mockSend } })) }));
const mockSecret = jest.fn();
jest.mock('@/lib/secrets', () => ({ getSecret: () => mockSecret() }));
jest.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => mockLimit(...args),
}));
jest.mock('@/lib/logger', () => ({
  logger: { error: (...a: unknown[]) => mockError(...a), warn: jest.fn(), info: jest.fn() },
}));

import { POST } from '@/app/api/enquiry/route';

const SITE = WEBSITE.ORIGINS[0];
const VISITOR = { name: 'Asha Rao', contact: 'asha@example.com', kind: 'business', website: '' };

function send(body: unknown, headers: Record<string, string> = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  return POST(
    new NextRequest(`${SITE}/api/enquiry`, {
      method: 'POST',
      body: raw,
      headers: {
        origin: SITE,
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(raw)),
        'x-forwarded-for': '203.0.113.9',
        ...headers,
      },
    }),
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.ENQUIRY_TO = 'inbox@example.com';
  mockSecret.mockResolvedValue('re_test');
  mockSend.mockResolvedValue({ data: { id: 'm1' }, error: null });
  mockLimit.mockResolvedValue({ allowed: true, remaining: 1, resetMs: 0 });
});
afterAll(() => {
  delete process.env.ENQUIRY_TO;
});

describe('a genuine enquiry', () => {
  it('is emailed to the address in the settings file, replying to the visitor', async () => {
    const res = await send(VISITOR);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toEqual({ ok: true });
    expect(mockSend.mock.calls[0][0]).toEqual({
      from: 'Raivan Global <noreply@raivanglobal.com>',
      to: ['inbox@example.com'],
      subject: 'Consultation request: Asha Rao',
      text: 'Name: Asha Rao\nContact: asha@example.com\nFor: A business\n\nSent from the RAIVAN Global website.',
      replyTo: 'asha@example.com',
    });
  });

  it('gives up on Resend after the time limit instead of hanging', async () => {
    await send(VISITOR);
    expect(mockSend.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('accepts several inboxes, comma separated', async () => {
    process.env.ENQUIRY_TO = 'a@example.com, b@example.com,';
    await send(VISITOR);
    expect(mockSend.mock.calls[0][0].to).toEqual(['a@example.com', 'b@example.com']);
  });

  it('has no reply address when the visitor left a phone number', async () => {
    await send({ ...VISITOR, contact: '+91 98200 00000', kind: 'private' });
    const mail = mockSend.mock.calls[0][0];
    expect(mail).not.toHaveProperty('replyTo');
    expect(mail.text).toContain('For: Personal or family');
  });

  it('works without JavaScript (a plain form post)', async () => {
    const res = await send(new URLSearchParams(VISITOR).toString(), {
      'content-type': 'application/x-www-form-urlencoded',
    });
    expect(res.status).toBe(200);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('cannot add lines or email headers through the name', async () => {
    await send({ ...VISITOR, name: 'A\r\nBcc: x@example.com' });
    expect(mockSend.mock.calls[0][0].subject).toBe('Consultation request: A Bcc: x@example.com');
  });

  it('cannot turn the contact field into several reply addresses', async () => {
    await send({ ...VISITOR, contact: 'a@example.com,b@example.com' });
    expect(mockSend.mock.calls[0][0]).not.toHaveProperty('replyTo');
  });
});

describe('who may send', () => {
  it.each(WEBSITE.ORIGINS)('accepts %s', async (origin) => {
    expect((await send(VISITOR, { origin })).status).toBe(200);
  });

  it.each([
    'https://audit.raivanglobal.com',
    'https://evil.example',
    'http://raivanglobal.com',
    'https://raivanglobal.com.evil.example',
    'null',
    '',
  ])('refuses origin "%s"', async (origin) => {
    const res = await send(VISITOR, { origin });
    expect(res.status).toBe(403);
    expect(mockSend).not.toHaveBeenCalled();
  });
});

describe('repeated requests', () => {
  it('limits each visitor, before reading what they sent', async () => {
    mockLimit.mockResolvedValue({ allowed: false, remaining: 0, resetMs: 61_000 });
    const res = await send('not json');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('61');
    expect(mockLimit).toHaveBeenCalledWith(
      'enquiry:203.0.113.9',
      RATE_LIMITS.ENQUIRY_WINDOW_MS,
      RATE_LIMITS.ENQUIRY_MAX_REQUESTS,
    );
  });

  it('limits all visitors together, so a flood cannot use up the email allowance', async () => {
    mockLimit.mockImplementation(async (key: string) => ({
      allowed: key !== 'enquiry:all',
      remaining: 0,
      resetMs: 1000,
    }));
    expect((await send(VISITOR)).status).toBe(429);
    expect(mockSend).not.toHaveBeenCalled();
  });
});

describe('what is refused', () => {
  it('pretends to accept a bot that filled the hidden field, and sends nothing', async () => {
    const res = await send({ ...VISITOR, website: 'http://spam.example' });
    expect(res.status).toBe(200);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it.each([
    ['no name', { ...VISITOR, name: '  ' }, 422],
    ['a contact that is too short', { ...VISITOR, contact: '1234' }, 422],
    ['a name that is not text', { ...VISITOR, name: { a: 1 } }, 422],
    ['broken JSON', '{', 400],
    ['null', 'null', 400],
  ])('%s', async (_what, body, status) => {
    expect((await send(body)).status).toBe(status);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('a body that is too large, or of unknown size', async () => {
    const tooBig = String(ENQUIRY.MAX_BODY_BYTES + 1);
    expect((await send(VISITOR, { 'content-length': tooBig })).status).toBe(413);
    expect((await send(VISITOR, { 'content-length': '' })).status).toBe(413);
  });
});

describe('when email does not work', () => {
  it('fails loudly if ENQUIRY_TO is not set', async () => {
    process.env.ENQUIRY_TO = '';
    expect((await send(VISITOR)).status).toBe(503);
    expect(mockError).toHaveBeenCalledWith(expect.stringContaining('ENQUIRY_TO'), 'enquiry');
  });

  it.each([
    ['refuses', () => mockSend.mockResolvedValue({ data: null, error: { message: 'no' } })],
    ['cannot be reached', () => mockSend.mockRejectedValue(new Error('offline'))],
  ])('tells the visitor when Resend %s, and never logs what they wrote', async (_what, arrange) => {
    arrange();
    expect((await send(VISITOR)).status).toBe(502);
    expect(JSON.stringify(mockError.mock.calls)).not.toMatch(/Asha|asha@/);
  });
});
