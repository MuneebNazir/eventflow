import { Injectable } from '@nestjs/common';
import {
  enrichResultSchema,
  type EnrichRequest,
  type EnrichResult,
} from '@eventflow/shared';
import { AppConfig } from '../config/app-config.service';
import { N8nCallError, isRetryableStatus } from './n8n.errors';

/** Path of the workflow's production webhook (docs/SPEC.md, N8N CONTRACT). */
export const N8N_ENRICH_PATH = '/webhook/eventflow-enrich';

/** Longest part of a response body quoted in an error message. */
const MAX_BODY_IN_MESSAGE = 300;

export interface EnrichResponse {
  result: EnrichResult;
  httpStatus: number;
}

/** Message of an error and of its cause (fetch puts the reason there). */
function errorText(error: unknown): string {
  const messageOf = (value: unknown): string | undefined =>
    typeof value === 'object' && value !== null && 'message' in value
      ? String(value.message)
      : undefined;
  const message = messageOf(error) ?? String(error);
  const cause =
    typeof error === 'object' && error !== null && 'cause' in error
      ? messageOf(error.cause)
      : undefined;
  return cause ? `${message}: ${cause}` : message;
}

function snippet(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_BODY_IN_MESSAGE
    ? `${flat.slice(0, MAX_BODY_IN_MESSAGE)}...`
    : flat;
}

/**
 * Calls the n8n enrich workflow. One hard deadline (N8N_TIMEOUT_MS) covers
 * connecting, waiting for the status line and reading the body. Every failure
 * is thrown as an N8nCallError that says whether a retry can help.
 */
@Injectable()
export class N8nClient {
  constructor(private readonly config: AppConfig) {}

  async enrich(request: EnrichRequest): Promise<EnrichResponse> {
    const url = `${this.config.n8nUrl}${N8N_ENRICH_PATH}`;
    const timeoutMs = this.config.n8nTimeoutMs;
    const signal = AbortSignal.timeout(timeoutMs);

    let status: number;
    let text: string;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-EventFlow-Secret': this.config.n8nSharedSecret,
        },
        body: JSON.stringify(request),
        redirect: 'manual',
        signal,
      });
      status = response.status;
      text = await response.text();
    } catch (error) {
      if (signal.aborted) {
        throw new N8nCallError(
          `n8n did not answer within ${timeoutMs} ms`,
          true,
          null,
          { cause: error },
        );
      }
      const message = errorText(error);
      throw new N8nCallError(`n8n request failed (${message})`, true, null, {
        cause: error,
      });
    }

    if (status !== 200) {
      const retryable = isRetryableStatus(status);
      throw new N8nCallError(
        `n8n responded ${status}: ${snippet(text) || '(empty body)'}`,
        retryable,
        status,
      );
    }

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch (error) {
      throw new N8nCallError(
        `n8n responded 200 with a body that is not JSON: ${snippet(text) || '(empty body)'}`,
        false,
        status,
        { cause: error },
      );
    }
    const parsed = enrichResultSchema.safeParse(body);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ');
      throw new N8nCallError(
        `n8n responded 200 with a body that breaks the contract (${issues}): ${snippet(text)}`,
        false,
        status,
      );
    }
    return { result: parsed.data, httpStatus: status };
  }
}
