import type { SwapRequest, SwapResponse } from '@aori/aori-ts';
import type { SdkEnvironment } from './environment';

export type SubmitSwapParams = SwapRequest;

/**
 * POST /swap — submits a signed order (ERC20) to the Aori API for settlement.
 * For native swaps the deposit is sent on-chain via `executeSwap` instead.
 * Throws when the API returns a non-2xx response.
 */
export async function submitSwap(
  params: SubmitSwapParams,
  env: SdkEnvironment,
): Promise<SwapResponse> {
  const res = await fetch(`${env.getAoriApiUrl()}/swap`, {
    method: 'POST',
    headers: env.getAoriHeaders(),
    body: JSON.stringify({ orderHash: params.orderHash, signature: params.signature }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({} as any));
    const msg = (errBody as { error?: string; message?: string })?.error
      || (errBody as { message?: string })?.message
      || `Submit failed: ${res.status}`;
    throw new Error(msg);
  }

  return (await res.json()) as SwapResponse;
}
