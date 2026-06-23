import {
  type Address,
  type Hash,
  type WalletClient,
  encodeFunctionData,
  erc20Abi,
  maxUint256,
} from 'viem';
import { sendTransaction, signTypedData } from 'viem/actions';
import type { QuoteResponse } from '@aori/aori-ts';
import type { SdkEnvironment } from '../api/environment';
import { submitSwap } from '../api/submit';
import { ChainSwitchError, QuoteStaleError, isUserRejectionError } from '../errors';
import { ChainSwitch } from './chainSwitch';
import { getPublicClient } from './publicClients';
import { type SwapWalletClient } from './walletClient';

/**
 * Ensures `ownerAddress` has at least `amount` allowance of `tokenAddress` for
 * `spenderAddress` (the Aori settlement contract for the chain). Reads the
 * current allowance on-chain; for USDT-style tokens that require it, resets to
 * 0 first; then approves `maxUint256` so future trades never re-prompt. Waits
 * for each tx receipt.
 *
 * Returns `true` when an approval tx was sent, `false` when the existing
 * allowance was already sufficient.
 */
export async function ensureAllowance(params: {
  walletClient: SwapWalletClient;
  ownerAddress: string;
  tokenAddress: string;
  spenderAddress: string;
  chainId: number;
  amount: bigint;
  env: SdkEnvironment;
  onTxHash?: (hash: Hash, kind: 'approval-reset' | 'approval') => void;
}): Promise<boolean> {
  const { walletClient, ownerAddress, tokenAddress, spenderAddress, chainId, amount, env, onTxHash } = params;

  const publicClient = getPublicClient(env, chainId);

  const currentAllowance = (await publicClient.readContract({
    address: tokenAddress as Address,
    abi: erc20Abi,
    functionName: 'allowance',
    args: [ownerAddress as Address, spenderAddress as Address],
  })) as bigint;

  if (currentAllowance >= amount) return false;

  const baseTx = {
    account: ownerAddress as Address,
    chain: walletClient.chain ?? null,
    to: tokenAddress as Address,
    value: 0n,
  } as const;

  if (currentAllowance > 0n) {
    const resetData = encodeFunctionData({
      abi: erc20Abi,
      functionName: 'approve',
      args: [spenderAddress as Address, 0n],
    });
    const resetHash = await sendTransaction(walletClient as WalletClient, { ...baseTx, data: resetData });
    onTxHash?.(resetHash, 'approval-reset');
    await publicClient.waitForTransactionReceipt({ hash: resetHash });
  }

  const approveData = encodeFunctionData({
    abi: erc20Abi,
    functionName: 'approve',
    args: [spenderAddress as Address, maxUint256],
  });
  const approveHash = await sendTransaction(walletClient as WalletClient, { ...baseTx, data: approveData });
  onTxHash?.(approveHash, 'approval');
  await publicClient.waitForTransactionReceipt({ hash: approveHash });

  return true;
}

export interface SignAndSubmitParams {
  quote: QuoteResponse;
  userAddress: string;
  walletClient: SwapWalletClient;
  env: SdkEnvironment;
  /** Called immediately before POSTing to /swap. Throw/return false to abort. */
  validateBeforeSubmit?: () => { canSubmit: boolean; reason?: string };
}

/**
 * Signs the order's EIP-712 typed data (built by the aori-ts client from the
 * cached /domain + /chains info) and POSTs the signature to `/swap`. Switches
 * the wallet to the typed-data chain before signing.
 */
export async function signAndSubmit(
  params: SignAndSubmitParams,
): Promise<{ orderHash: string; signature: string }> {
  const { quote, userAddress, walletClient, env, validateBeforeSubmit } = params;

  if (!walletClient) throw new Error('Wallet client not available');
  if (!quote.orderHash) throw new Error('Quote response missing order hash');

  try {
    const aori = await env.getAoriClient();

    // viem-backed TypedDataSigner: switch chain (if the domain demands it) then sign.
    const signer = {
      signTypedData: async (signParams: any): Promise<string> => {
        if (signParams?.domain?.chainId != null) {
          await ChainSwitch(walletClient, Number(signParams.domain.chainId));
        }
        return signTypedData(walletClient as WalletClient, {
          account: userAddress as Address,
          domain: signParams.domain,
          types: signParams.types,
          primaryType: signParams.primaryType,
          message: signParams.message,
        });
      },
    };

    const { orderHash, signature } = await aori.signReadableOrder(quote, signer, userAddress);

    if (validateBeforeSubmit) {
      const validation = validateBeforeSubmit();
      if (!validation.canSubmit) throw new QuoteStaleError(validation.reason);
    }

    await submitSwap({ orderHash, signature }, env);
    return { orderHash, signature };
  } catch (error) {
    if (error instanceof QuoteStaleError) throw error;
    // A ChainSwitchError already carries a precise, user-actionable message
    // (user rejected the switch, wallet on the wrong network, etc.) — surface
    // it as-is rather than masking it.
    if (error instanceof ChainSwitchError) throw error;
    if (isUserRejectionError(error)) {
      throw new Error('User rejected the signing request');
    }
    // Surface the real signing/submit error. The previous
    // `message.includes('chain')` heuristic mislabeled unrelated errors (e.g.
    // MetaMask's "chainId must match the active chain") as a switch failure.
    throw error;
  }
}
