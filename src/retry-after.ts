/**
 * Milliseconds to wait according to a Retry-After header, which RFC 9110
 * allows as delay-seconds or as an HTTP-date. A past date means "now".
 * Returns undefined for a missing or malformed value.
 */
export function parseRetryAfter(
  value: string | null | undefined,
  now: number = Date.now(),
): number | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw);
    return Number.isSafeInteger(seconds) ? seconds * 1000 : undefined;
  }
  // Only accept real HTTP-dates; Date.parse is lenient with other strings.
  if (!/^[A-Za-z]{3},? /.test(raw)) return undefined;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(at - now, 0);
}
