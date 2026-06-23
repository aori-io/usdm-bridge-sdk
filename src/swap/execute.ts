import { type Address, type Hash, type WalletClient } from 'viem';
import { sendTransaction } from 'viem/actions';
import type { QuoteResponse, TxExecutor } from '@aori/aori-ts';
import type { SdkEnvironment } from '../api/environment';
import { getChainConfig, keyToChainId } from '../chains/chainKeys';
import { QuoteStaleError } from '../errors';
import { ChainSwitch } from './chainSwitch';
import { getPublicClient } from './publicClients';
import { ensureAllowance, signAndSubmit } from './steps';
import { type SwapWalletClient, resolveChainId } from './walletClient';

/** Stages reported via the `onStep` callback during `executeSwap`. */
export type ExecutionStep =
  | { kind: 'chain-switch'; chainId: number }
  | { kind: 'approval-skipped'; tokenAddress: string; chainId: number }
  | { kind: 'approval-reset-sent'; hash: Hash }
  | { kind: 'approval-sent'; hash: Hash }
  | { kind: 'deposit-sent'; hash: Hash; chainId: number }
  | { kind: 'signing' }
  | { kind: 'submitted'; orderHash: string; signature: string }
  | { kind: 'done'; orderHash: string };

export interface ExecuteSwapParams {
  quote: QuoteResponse;
  walletClient: SwapWalletClient;
  /** Defaults to `walletClient.account.address`. */
  userAddress?: string;
  /** Per-stage progress hook. */
  onStep?: (step: ExecutionStep) => void;
  /** Fired on every TRANSACTION hash (approvals + deposit). */
  onTxHash?: (hash: Hash, kind: 'approval' | 'approval-reset' | 'deposit') => void;
  /**
   * Optional staleness check called before submitting (ERC20) the signature.
   * Returning `{ canSubmit: false }` raises `QuoteStaleError`.
   */
  validateBeforeSubmit?: () => { canSubmit: boolean; reason?: string };
  /** When true, skips the implicit chain switch to the input chain. */
  skipChainSwitch?: boolean;
  abortSignal?: AbortSignal;
}

export interface ExecuteSwapResult {
  orderHash: string;
  signature?: string;
  txHashes: Hash[];
  /** True for native (deposit) swaps — those that lack a `signingHash`. */
  isNativeDeposit: boolean;
  /**
   * Approximate block time of the deposit chain (ms). Use this to delay the
   * first `pollStatus` call after a native deposit, mirroring the widget.
   */
  depositChainBlockTimeMs: number;
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Swap execution aborted', 'AbortError');
  }
}

/**
 * End-to-end swap execution against the Aori API:
 *
 *   1. Chain-switch the wallet to the input chain (unless `skipChainSwitch`).
 *   2. If the quote is native (no `signingHash`): execute the deposit via the
 *      aori-ts client with a viem-backed `TxExecutor`.
 *   3. Otherwise (ERC20): ensure allowance for the Aori settlement contract,
 *      then sign the EIP-712 order and `POST /swap`.
 *
 * Returns enough metadata for the caller to drive `pollStatus` correctly
 * (notably `depositChainBlockTimeMs` to delay the first poll after a native
 * deposit, matching the widget's behavior).
 */
export async function executeSwap(
  params: ExecuteSwapParams,
  env: SdkEnvironment,
): Promise<ExecuteSwapResult> {
  const { quote, walletClient, onStep, onTxHash, validateBeforeSubmit, skipChainSwitch, abortSignal } = params;

  const userAddress = params.userAddress || walletClient.account?.address;
  if (!userAddress) {
    throw new Error('userAddress is required (walletClient.account is missing)');
  }

  const result: ExecuteSwapResult = {
    orderHash: quote.orderHash,
    txHashes: [],
    isNativeDeposit: false,
    depositChainBlockTimeMs: 0,
  };

  const aori = await env.getAoriClient();
  const srcChainId = keyToChainId(quote.inputChain);
  if (!srcChainId) throw new Error(`Unknown input chain: ${quote.inputChain}`);

  // Ensure the wallet is on the input chain before approval/deposit/signing.
  if (!skipChainSwitch) {
    const currentChainId = await resolveChainId(walletClient);
    if (currentChainId !== srcChainId) {
      onStep?.({ kind: 'chain-switch', chainId: srcChainId });
      await ChainSwitch(walletClient, srcChainId);
      await new Promise((r) => setTimeout(r, 800));
    }
  }

  checkAborted(abortSignal);

  // ── Native deposit path ───────────────────────────────────────────────────
  if (aori.isNativeSwap(quote)) {
    result.isNativeDeposit = true;
    result.depositChainBlockTimeMs = getChainConfig(srcChainId)?.blockTimeMs ?? 5_000;

    const publicClient = getPublicClient(env, srcChainId);
    const txExecutor: TxExecutor = {
      sendTransaction: async (request) => {
        const hash = await sendTransaction(walletClient as WalletClient, {
          account: userAddress as Address,
          chain: walletClient.chain ?? null,
          to: request.to as Address,
          data: (request.data || '0x') as `0x${string}`,
          value: BigInt(request.value || '0'),
        });
        result.txHashes.push(hash);
        onTxHash?.(hash, 'deposit');
        onStep?.({ kind: 'deposit-sent', hash, chainId: srcChainId });
        return {
          hash,
          wait: async () => publicClient.waitForTransactionReceipt({ hash }),
        };
      },
      estimateGas: async (request) =>
        publicClient.estimateGas({
          account: userAddress as Address,
          to: request.to as Address,
          data: (request.data || '0x') as `0x${string}`,
          value: BigInt(request.value || '0'),
        }),
    };

    if (validateBeforeSubmit) {
      const validation = validateBeforeSubmit();
      if (!validation.canSubmit) {
        throw new QuoteStaleError(validation.reason || 'Quote expired before deposit');
      }
    }

    const txResp = (await aori.executeSwap(quote, { type: 'native', txExecutor })) as {
      success?: boolean;
      txHash?: string;
      error?: string;
    };
    if (txResp && 'success' in txResp && !txResp.success) {
      throw new Error(txResp.error || 'Native swap failed');
    }

    onStep?.({ kind: 'done', orderHash: quote.orderHash });
    return result;
  }

  // ── ERC20 path ──────────────────────────────────────────────────────────
  const spender = aori.getChain(quote.inputChain)?.address;
  if (!spender) throw new Error(`No Aori contract address for chain ${quote.inputChain}`);

  const sentApproval = await ensureAllowance({
    walletClient,
    ownerAddress: userAddress,
    tokenAddress: quote.inputToken,
    spenderAddress: spender,
    chainId: srcChainId,
    amount: BigInt(quote.inputAmount),
    env,
    onTxHash: (hash, kind) => {
      result.txHashes.push(hash);
      onTxHash?.(hash, kind);
      onStep?.(kind === 'approval-reset' ? { kind: 'approval-reset-sent', hash } : { kind: 'approval-sent', hash });
    },
  });
  if (!sentApproval) {
    onStep?.({ kind: 'approval-skipped', tokenAddress: quote.inputToken, chainId: srcChainId });
  }

  checkAborted(abortSignal);

  onStep?.({ kind: 'signing' });
  const submitted = await signAndSubmit({ quote, userAddress, walletClient, env, validateBeforeSubmit });
  result.signature = submitted.signature;
  onStep?.({ kind: 'submitted', orderHash: submitted.orderHash, signature: submitted.signature });

  onStep?.({ kind: 'done', orderHash: quote.orderHash });
  return result;
}
