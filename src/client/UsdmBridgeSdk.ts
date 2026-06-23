import type { Hash } from 'viem';
import type { QuoteResponse, SwapResponse } from '@aori/aori-ts';
import { SdkEnvironment } from '../api/environment';
import {
  type RequestQuoteParams,
  requestQuote,
} from '../api/quotes';
import { submitSwap, type SubmitSwapParams } from '../api/submit';
import {
  type OrderStatusResult,
  type PollOrderStatusOptions,
  pollOrderStatus,
} from '../api/status';
import type { UsdmBridgeConfig, TokenRef } from '../config/types';
import { UnsupportedPairError } from '../errors';
import {
  type ScreeningResult,
  screenWallet,
} from '../screening/walletScreening';
import {
  type BridgeParams,
  type BridgeResult,
  bridge,
} from '../swap/bridge';
import {
  type ExecuteSwapParams,
  type ExecuteSwapResult,
  executeSwap,
} from '../swap/execute';
import {
  type SignAndSubmitParams,
  ensureAllowance,
  signAndSubmit,
} from '../swap/steps';
import { type SwapWalletClient } from '../swap/walletClient';

const sameTokenRef = (a: TokenRef, b: { chainId: number; address: string }) =>
  a.chainId === b.chainId && a.address.toLowerCase() === b.address.toLowerCase();

export class UsdmBridgeSdk {
  readonly config: UsdmBridgeConfig;
  readonly env: SdkEnvironment;

  constructor(config: UsdmBridgeConfig = {}) {
    this.config = config;
    this.env = new SdkEnvironment({
      apiKey: config.apiKey,
      aoriApiBaseUrl: config.aoriApiBaseUrl,
      rpcOverrides: config.rpcOverrides,
    });
  }

  /**
   * Validates that the input/output pair satisfies the integrator's
   * `tokens.supported*` allow-lists. This is the primary mechanism for binding
   * one side of the pair to USDM (or any other asset) — set
   * `supportedOutputTokens: [{ chainId: 4326, address: USDM }]` and any quote
   * request that doesn't match will throw `UnsupportedPairError`.
   */
  isPairAllowed(
    input: { chainId: number; address: string },
    output: { chainId: number; address: string },
  ): boolean {
    const t = this.config.tokens;
    if (!t) return true;

    if (t.supportedInputChains?.length && !t.supportedInputChains.includes(input.chainId)) return false;
    if (t.supportedOutputChains?.length && !t.supportedOutputChains.includes(output.chainId)) return false;
    if (
      t.supportedInputTokens?.length &&
      !t.supportedInputTokens.some((ref) => sameTokenRef(ref, input))
    ) return false;
    if (
      t.supportedOutputTokens?.length &&
      !t.supportedOutputTokens.some((ref) => sameTokenRef(ref, output))
    ) return false;

    return true;
  }

  /**
   * Fetch a single quote from the Aori API. Enforces `tokens.supported*`
   * allow-lists before hitting the network.
   */
  async getQuote(params: RequestQuoteParams): Promise<QuoteResponse> {
    const input = { chainId: params.srcChainId, address: params.srcTokenAddress };
    const output = { chainId: params.dstChainId, address: params.dstTokenAddress };
    if (!this.isPairAllowed(input, output)) {
      throw new UnsupportedPairError(
        `Pair not allowed by SDK config: ${input.chainId}:${input.address} -> ${output.chainId}:${output.address}`,
      );
    }

    return requestQuote(params, {
      env: this.env,
      defaultTimeoutMs: this.config.settings?.quoteTimeoutMs,
    });
  }

  /**
   * High-level swap orchestration. See `executeSwap` in `swap/execute.ts` for
   * the native vs ERC20 semantics.
   */
  executeSwap(params: ExecuteSwapParams): Promise<ExecuteSwapResult> {
    return executeSwap(params, this.env);
  }

  /**
   * One-shot end-to-end bridge: runs `executeSwap`, waits the deposit-chain
   * settle delay, polls until terminal status, and fires
   * `onSuccess`/`onFailure`/`onSettled` with a single `BridgeResult`.
   */
  bridge(params: BridgeParams): Promise<BridgeResult> {
    return bridge(params, this.env);
  }

  /**
   * Poll `/data/status/{orderHash}` until terminal status, deadline, or abort.
   * Defaults to `settings.pollingIntervalMs` and `settings.statusTimeoutMs`.
   */
  pollStatus(
    orderHash: string,
    opts: PollOrderStatusOptions = {},
  ): Promise<OrderStatusResult> {
    return pollOrderStatus(orderHash, this.env, {
      interval: this.config.settings?.pollingIntervalMs,
      timeout: this.config.settings?.statusTimeoutMs,
      ...opts,
    });
  }

  // ── Low-level primitives (also exported as standalone fns) ────────────────

  ensureAllowance(params: {
    walletClient: SwapWalletClient;
    ownerAddress: string;
    tokenAddress: string;
    spenderAddress: string;
    chainId: number;
    amount: bigint;
    onTxHash?: (hash: Hash, kind: 'approval-reset' | 'approval') => void;
  }): Promise<boolean> {
    return ensureAllowance({ ...params, env: this.env });
  }

  signAndSubmit(params: Omit<SignAndSubmitParams, 'env'>): Promise<{ orderHash: string; signature: string }> {
    return signAndSubmit({ ...params, env: this.env });
  }

  submitSwap(params: SubmitSwapParams): Promise<SwapResponse> {
    return submitSwap(params, this.env);
  }

  screenWallet(address: string): Promise<ScreeningResult> {
    return screenWallet(address, this.config.walletScreening);
  }
}
