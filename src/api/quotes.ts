import { parseUnits, getAddress } from 'viem';
import type { QuoteRequest, QuoteResponse } from '@aori/aori-ts';
import type { SdkEnvironment } from './environment';
import { chainIdToKey } from '../chains/chainKeys';
import { QuoteRequestError } from '../errors';

export interface RequestQuoteParams {
  srcChainId: number;
  dstChainId: number;
  srcTokenAddress: string;
  dstTokenAddress: string;
  /**
   * The amount the user wants to send on the source chain. Two forms:
   *  - `bigint`: raw on-chain units (e.g. `1_000_000n` = 1 USDC at 6 decimals).
   *    `srcTokenDecimals` is not required.
   *  - `string` or `number`: a human-readable decimal amount (e.g. `"1"`,
   *    `"1.5"`, `0.5`). `srcTokenDecimals` is REQUIRED and `parseUnits` is
   *    applied. `"1"` and `"1.0"` are equivalent.
   *
   * To avoid ambiguity, digit-only strings are NOT treated as raw units. If
   * you have raw units in a string, convert to bigint first: `BigInt(str)`.
   */
  amount: bigint | string | number;
  /** Required when `amount` is a string or number. Ignored for bigint. */
  srcTokenDecimals?: number;
  srcWalletAddress: string;
  /** Defaults to `srcWalletAddress`. */
  dstWalletAddress?: string;
  /** Hard timeout for this single quote fetch. Default: ctx.defaultTimeoutMs or 15000. */
  timeoutMs?: number;
  /** External abort signal, composed with the internal timeout. */
  signal?: AbortSignal;
}

export interface RequestQuoteContext {
  env: SdkEnvironment;
  /** Default request timeout. */
  defaultTimeoutMs?: number;
}

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/**
 * Normalize the user-facing `amount` into a raw on-chain units string.
 *
 * Contract:
 *  - `bigint` is always raw on-chain units. No `decimals` needed.
 *  - `string` / `number` is always a decimal human amount. `decimals` is
 *    REQUIRED. `parseUnits(amount, decimals)` is applied. `"1"`, `"1.0"`,
 *    `1` all map to the same raw value.
 *
 * Digit-only strings are intentionally NOT treated as raw units — pass raw
 * values as `bigint` to disambiguate.
 */
function normalizeAmount(
  amount: RequestQuoteParams['amount'],
  decimals: number | undefined,
): string {
  if (typeof amount === 'bigint') return amount.toString();

  const str = String(amount).trim();
  if (str.length === 0) throw new Error('amount is empty');
  if (!/^\d+(\.\d+)?([eE][+-]?\d+)?$/.test(str)) {
    throw new Error(`Invalid amount: ${str}`);
  }

  if (decimals == null) {
    throw new Error(
      `srcTokenDecimals is required when passing amount as a string or number (${str}). ` +
        `Pass amount as a bigint to send raw on-chain units instead.`,
    );
  }
  return parseUnits(str, decimals).toString();
}

/**
 * Compose an external `AbortSignal` with an internal timeout.
 */
function withTimeout(timeoutMs: number, external?: AbortSignal): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController();
  const onAbort = () => controller.abort((external as any)?.reason);
  if (external) {
    if (external.aborted) controller.abort((external as any).reason);
    else external.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
  return {
    signal: controller.signal,
    cancel: () => {
      clearTimeout(timer);
      if (external) external.removeEventListener('abort', onAbort);
    },
  };
}

/**
 * POST /quote — fetches a quote from the Aori API. Throws `QuoteRequestError`
 * for HTTP errors or a missing order hash. Uses raw `fetch` (relative-path
 * friendly in the browser); the EIP-712 signing path uses the aori-ts client.
 */
export async function requestQuote(
  params: RequestQuoteParams,
  ctx: RequestQuoteContext,
): Promise<QuoteResponse> {
  const {
    srcChainId,
    dstChainId,
    srcTokenAddress,
    dstTokenAddress,
    amount,
    srcTokenDecimals,
    srcWalletAddress,
    dstWalletAddress,
  } = params;

  const inputChain = chainIdToKey(srcChainId);
  const outputChain = chainIdToKey(dstChainId);
  if (!inputChain) throw new Error(`Unknown srcChainId: ${srcChainId}`);
  if (!outputChain) throw new Error(`Unknown dstChainId: ${dstChainId}`);

  const normalizedAmount = normalizeAmount(amount, srcTokenDecimals);

  const body: QuoteRequest = {
    offerer: srcWalletAddress || ZERO_ADDRESS,
    recipient: dstWalletAddress || srcWalletAddress || ZERO_ADDRESS,
    inputToken: getAddress(srcTokenAddress),
    outputToken: getAddress(dstTokenAddress),
    inputAmount: normalizedAmount,
    inputChain,
    outputChain,
  };

  const timeoutMs = params.timeoutMs ?? ctx.defaultTimeoutMs ?? 15_000;
  const { signal, cancel } = withTimeout(timeoutMs, params.signal);

  let res: Response;
  try {
    res = await fetch(`${ctx.env.getAoriApiUrl()}/quote`, {
      method: 'POST',
      headers: ctx.env.getAoriHeaders(),
      body: JSON.stringify(body),
      signal,
    });
  } finally {
    cancel();
  }

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({} as any));
    const msg = (errBody as { error?: string; message?: string })?.error
      || (errBody as { message?: string })?.message
      || res.statusText;
    throw new QuoteRequestError(`Quote request failed: ${msg}`, { status: res.status });
  }

  const raw = (await res.json()) as QuoteResponse;
  if (!raw?.orderHash) {
    throw new QuoteRequestError('No quote returned for this pair', { emptyQuotes: true });
  }

  // The Aori API returns startTime/endTime as numeric strings; coerce to
  // numbers so downstream freshness/expiry checks don't choke.
  return {
    ...raw,
    startTime: Number(raw.startTime),
    endTime: Number(raw.endTime),
  };
}
