/**
 * POST /api/enquiry — the consultation form on raivanglobal.com. Caddy passes on
 * this one route from that domain, without cookies (deploy/Caddyfile). Public and
 * unauthenticated by design: it reads no user data and stores nothing.
 */

import type { NextRequest, NextResponse } from 'next/server';
import { ENQUIRY, RATE_LIMITS, WEBSITE } from '@/config';
import { apiError, apiSuccess } from '@/lib/api/response';
import { isBot, parseEnquiry, sendEnquiry } from '@/lib/enquiry/enquiry-service';
import { checkRateLimit } from '@/lib/rate-limit';
import { getClientIp } from '@/lib/security/client-ip';

const { ERROR } = ENQUIRY;

function noStore(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

const refuse = (error: string, status: number) => noStore(apiError(error, status));

/** A 429 when `key` has used up its limit, otherwise null. */
async function overLimit(key: string, windowMs: number, max: number): Promise<NextResponse | null> {
  const { allowed, resetMs } = await checkRateLimit(`enquiry:${key}`, windowMs, max);
  if (allowed) return null;
  const response = refuse(ERROR.RATE, 429);
  response.headers.set('Retry-After', String(Math.ceil(resetMs / 1000)));
  return response;
}

async function readForm(request: NextRequest): Promise<Record<string, unknown> | null> {
  try {
    const isJson = request.headers.get('content-type')?.includes('application/json');
    const data: unknown = isJson
      ? await request.json()
      : Object.fromEntries(await request.formData());
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  // Browsers always send Origin on a POST.
  const origin = request.headers.get('origin') ?? '';
  if (!(WEBSITE.ORIGINS as readonly string[]).includes(origin)) return refuse(ERROR.ORIGIN, 403);

  const limited = await overLimit(
    getClientIp(request.headers),
    RATE_LIMITS.ENQUIRY_WINDOW_MS,
    RATE_LIMITS.ENQUIRY_MAX_REQUESTS,
  );
  if (limited) return limited;

  const size = Number(request.headers.get('content-length'));
  if (!size || size > ENQUIRY.MAX_BODY_BYTES) return refuse(ERROR.BODY, 413);
  const form = await readForm(request);
  if (!form) return refuse(ERROR.BODY, 400);
  if (isBot(form)) return noStore(apiSuccess({ ok: true }));

  const enquiry = parseEnquiry(form);
  if (!enquiry) return refuse(ERROR.FIELDS, 422);

  const flooded = await overLimit(
    'all',
    RATE_LIMITS.ENQUIRY_ALL_WINDOW_MS,
    RATE_LIMITS.ENQUIRY_ALL_MAX_REQUESTS,
  );
  if (flooded) return flooded;

  const error = await sendEnquiry(enquiry);
  if (error) return refuse(error, error === ERROR.UNCONFIGURED ? 503 : 502);
  return noStore(apiSuccess({ ok: true }));
}
