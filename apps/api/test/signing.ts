import { createHmac } from 'node:crypto';

/** Headers for a correctly signed request, as a sender would build them. */
export function signedHeaders(
  secret: string,
  body: string,
  options: { timestamp?: number; idempotencyKey?: string } = {},
): Record<string, string> {
  const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Timestamp': timestamp,
    'X-Signature': `sha256=${signature}`,
  };
  if (options.idempotencyKey !== undefined) {
    headers['X-Idempotency-Key'] = options.idempotencyKey;
  }
  return headers;
}
