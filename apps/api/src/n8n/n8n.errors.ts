/**
 * A failed call to the n8n workflow, classified per docs/SPEC.md (WORKER):
 * timeouts, network errors, 5xx, 408 and 429 are retryable; any other 4xx
 * (or other unexpected status) and a 200 body that breaks the contract are
 * unrecoverable.
 */
export class N8nCallError extends Error {
  override readonly name = 'N8nCallError';

  constructor(
    message: string,
    readonly retryable: boolean,
    /** HTTP status of n8n's response, null when no response arrived. */
    readonly httpStatus: number | null,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/** Statuses worth retrying besides 5xx. */
const RETRYABLE_STATUSES = new Set([408, 429]);

export function isRetryableStatus(status: number): boolean {
  return status >= 500 || RETRYABLE_STATUSES.has(status);
}
