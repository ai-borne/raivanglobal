/**
 * Refuses browser writes that come from another origin. SameSite=Lax cookies do
 * not stop a sibling domain (e.g. the site on the parent domain), so /api checks
 * who is asking. Server-to-server callers send neither header and pass; they
 * authenticate with their own signatures.
 */

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isForeignOriginWrite(method: string, headers: Headers): boolean {
  if (READ_METHODS.has(method)) return false;

  // Set by the browser and not forgeable by page scripts.
  const site = headers.get('sec-fetch-site');
  if (site) return site !== 'same-origin' && site !== 'none';

  // Older browsers: compare Origin with the host that was asked.
  const origin = headers.get('origin');
  if (!origin) return false;
  const host = headers.get('x-forwarded-host') ?? headers.get('host');
  try {
    return new URL(origin).host !== host;
  } catch {
    return true; // "null" (sandboxed frame) or junk
  }
}
