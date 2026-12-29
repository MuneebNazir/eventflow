import { createHmac, timingSafeEqual } from 'node:crypto';

/** Maximum distance between X-Timestamp and the server clock, in seconds. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

const SIGNATURE_PATTERN = /^sha256=([0-9a-f]{64})$/i;
const TIMESTAMP_PATTERN = /^\d{1,12}$/;

/** HMAC-SHA256 of `{timestamp}.{rawBody}` as lowercase hex. */
export function computeSignature(
  secret: string,
  timestamp: string,
  rawBody: Buffer,
): string {
  return createHmac('sha256', secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest('hex');
}

/**
 * Checks X-Timestamp and X-Signature for one request. Returns false for a
 * missing, malformed, stale or wrong value; the caller does not learn which.
 * The digest comparison is constant time.
 */
export function verifySignature(params: {
  secret: string;
  rawBody: Buffer;
  signatureHeader: string | undefined;
  timestampHeader: string | undefined;
  nowSeconds: number;
}): boolean {
  const { secret, rawBody, signatureHeader, timestampHeader, nowSeconds } =
    params;
  if (!signatureHeader || !timestampHeader) return false;
  if (!TIMESTAMP_PATTERN.test(timestampHeader)) return false;

  const match = SIGNATURE_PATTERN.exec(signatureHeader.trim());
  const provided = Buffer.from(match?.[1] ?? '', 'hex');
  const expected = Buffer.from(
    computeSignature(secret, timestampHeader, rawBody),
    'hex',
  );
  // Always run the comparison, even after a format failure, so timing does
  // not depend on which check failed. Both buffers are 32 bytes when valid.
  const digestOk =
    provided.length === expected.length && timingSafeEqual(provided, expected);
  const fresh =
    Math.abs(nowSeconds - Number(timestampHeader)) <=
    SIGNATURE_TOLERANCE_SECONDS;
  return match !== null && digestOk && fresh;
}
