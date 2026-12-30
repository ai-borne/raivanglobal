/** The visitor's address. Caddy sets X-Forwarded-For itself and drops any value a client sent. */
export function getClientIp(headers: Headers): string {
  return (
    headers.get('x-forwarded-for')?.split(',')[0]?.trim() || headers.get('x-real-ip') || 'unknown'
  );
}
