import { getJson } from './http.ts';
import type { RequestResult } from './http.ts';

export type AvailabilityResult = Exclude<RequestResult, { kind: 'data' }> | { kind: 'available' };

export async function queryAvailability(base: string, signal: AbortSignal): Promise<AvailabilityResult> {
  const result = await getJson(`${base}/health`, { signal });
  if (result.kind !== 'data') return result;
  if (typeof result.value === 'object' && result.value !== null && 'status' in result.value && result.value.status === 'ok') {
    return { kind: 'available' };
  }
  return { kind: 'invalid-response' };
}
