import { describe, expect, it } from 'vitest';
import type { OrderRequest } from '../../../shared/schemas.ts';
import { ApiError } from '../api.ts';
import { failureStatus } from './use-order-submission.ts';

const request = { clientOrderId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' } as OrderRequest;

describe('failureStatus', () => {
  it('treats a 4xx as a known refusal, so the next send may use a new key', () => {
    expect(failureStatus(new ApiError(409, { error: 'Limite enfreinte' }), request)).toEqual({
      kind: 'rejected',
      message: 'Limite enfreinte',
    });
  });

  it('keeps the exact request when the outcome is unknown', () => {
    expect(failureStatus(new ApiError(502, { error: "Le courtier n'a pas confirmé" }), request)).toEqual({
      kind: 'unknown',
      message: "Le courtier n'a pas confirmé",
      request,
    });
    expect(failureStatus(new TypeError('Failed to fetch'), request)).toMatchObject({ kind: 'unknown', request });
  });
});
