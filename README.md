# @aori/usdm-bridge-sdk

Headless TypeScript SDK for the [Aori](https://aori.io) API that powers the [`@aori/mega-swap-widget`](https://www.npmjs.com/package/@aori/mega-swap-widget). Same quote, sign, submit, and status-tracking flow as the widget — without React, wagmi, or any UI. Built on [`@aori/aori-ts`](https://www.npmjs.com/package/@aori/aori-ts).

Use this when you want to bridge to/from USDM on MegaETH (or any other Aori-supported pair) from a backend job, a CLI, a custom UI, or a non-React framework.

## Install

```bash
npm install @aori/usdm-bridge-sdk viem
# or
bun add @aori/usdm-bridge-sdk viem
```

`viem` is a required peer **whether or not you use the ethers adapter** — see [Using ethers v6](#using-ethers-v6-as-an-integrator-side-adapter). `ethers` is an optional peer; install it only if you want your application code to construct the wallet client through the ethers adapter:

```bash
npm install @aori/usdm-bridge-sdk viem ethers
```

`@aori/aori-ts` is a regular dependency and installs automatically.

## Configure

`UsdmBridgeConfig` mirrors the widget's `aori.config.ts` shape, minus the theme/appearance/wallet-modal fields. The example below binds the **output** side of every pair to USDM on MegaETH (chain `4326`), which is the canonical Aori "USDM bridge" setup.

```ts
import type { UsdmBridgeConfig } from '@aori/usdm-bridge-sdk';

export const usdmBridgeConfig: UsdmBridgeConfig = {
  // Absolute base for backend use, or a relative proxy path in the browser.
  aoriApiBaseUrl: 'https://api.aori.io',
  rpcOverrides: {
    1: '/api/rpc/1',
    10: '/api/rpc/10',
    56: '/api/rpc/56',
    143: '/api/rpc/143',
    4326: '/api/rpc/4326',
    8453: '/api/rpc/8453',
    42161: '/api/rpc/42161',
  },
  tokens: {
    defaultBase: { chainId: 1, address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' }, // USDC Ethereum
    defaultQuote: { chainId: 4326, address: '0xFAfDdbb3FC7688494971a79cc65DCa3EF82079E7' }, // USDM MegaETH
    supportedOutputTokens: [
      { chainId: 4326, address: '0xFAfDdbb3FC7688494971a79cc65DCa3EF82079E7' },
    ],
    supportedOutputChains: [4326],
  },
  walletScreening: {
    enabled: true,
    useChainalysisOracle: true,
    screeningUrl: '/api/screening',
  },
  settings: {
    pollingIntervalMs: 4000,
    statusTimeoutMs: 300_000,
  },
};
```

`getQuote` rejects any pair whose input or output isn't in the configured `supported*` lists with `UnsupportedPairError` — that's how you keep one side of every quote bound to USDM.

> **Browser vs Node base URL:** `aoriApiBaseUrl` accepts an **absolute** URL (used as-is) or a **relative** path (e.g. `/api/aori`). Relative paths are resolved against `window.location.origin` in the browser; in Node there's no origin to resolve against, so backend callers **must** pass an absolute URL (`https://api.aori.io` or an absolute proxy URL).

## One-shot bridge (recommended)

`sdk.bridge(...)` runs the entire flow — `executeSwap`, the deposit-chain settle delay, and `pollStatus` — and resolves only after the order reaches a terminal state. Use the `onSuccess` / `onFailure` / `onSettled` hooks to trigger code in your application when the swap completes. All three are awaited before the returned promise resolves, so you can `await` side effects (analytics, crediting an account, sending a push notification, …) inline:

```ts
import { UsdmBridgeSdk } from '@aori/usdm-bridge-sdk';

const sdk = new UsdmBridgeSdk(usdmBridgeConfig);

const quote = await sdk.getQuote({ /* … */ });

const result = await sdk.bridge({
  quote,
  walletClient,
  onStep:         (step)   => console.log('step:', step.kind),
  onStatusChange: (status) => console.log('status:', status.status),

  onSuccess: async (r) => {
    await fetch('/api/credit-user', {
      method: 'POST',
      body: JSON.stringify({ userId, dstTxHash: r.dstTxHash, amount: r.quote.outputAmount }),
    });
  },
  onFailure: (r) => sentry.captureMessage('bridge failed', { extra: r }),
  onSettled: (r) => analytics.track('bridge_settled', { outcome: r.outcome, orderHash: r.orderHash }),
});

if (result.outcome === 'success') {
  console.log('Settled:', result.dstTxHash, result.explorerUrl);
} else {
  console.warn('Did not settle:', result.status.status);
}
```

`bridge()` resolves regardless of outcome — `result.outcome` is `'success'` for `COMPLETED`/`SUCCEEDED` and `'failure'` for `FAILED`/`CANCELLED`. The promise only **rejects** for actual errors: network failures, user-rejected signing, abort, or anything thrown from your hooks. If a hook throws, `bridge()` propagates the error so you can fail-fast on, say, a downstream API rejecting the credit.

Cancel a bridge in flight with an `AbortSignal`:

```ts
const ac = new AbortController();
const promise = sdk.bridge({ quote, walletClient, abortSignal: ac.signal, onSuccess });
// later…
ac.abort();
```

If you'd rather drive `executeSwap` and `pollStatus` separately (e.g. to render distinct "submitting" vs "settling" UI states), the lower-level flow below still works.

## Quote → Swap → Status (low-level)

```ts
import { UsdmBridgeSdk } from '@aori/usdm-bridge-sdk';
import { createWalletClient, custom } from 'viem';
import { mainnet } from 'viem/chains';
import { usdmBridgeConfig } from './usdm-bridge.config';

const sdk = new UsdmBridgeSdk(usdmBridgeConfig);

const walletClient = createWalletClient({
  account: '0xYourAddress',
  chain: mainnet,
  transport: custom(window.ethereum!),
});

// 1. Fetch a quote
const quote = await sdk.getQuote({
  srcChainId: 1,
  dstChainId: 4326,
  srcTokenAddress: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', // USDC Ethereum
  dstTokenAddress: '0xFAfDdbb3FC7688494971a79cc65DCa3EF82079E7', // USDM MegaETH
  amount: '100',           // decimal human amount (100 USDC)
  srcTokenDecimals: 6,     // required for string/number `amount`
  // or: amount: 100_000_000n   // bigint = raw on-chain units (no decimals needed)
  srcWalletAddress: '0xYourAddress',
});

console.log(`Order ${quote.orderHash}: ${quote.inputAmount} -> ${quote.outputAmount}`);

// 2. Execute (chain-switch + approval + deposit, or chain-switch + sign + submit)
const result = await sdk.executeSwap({
  quote,
  walletClient,
  onStep: (step) => console.log('step:', step),
  onTxHash: (hash, kind) => console.log(`${kind} tx: ${hash}`),
});

console.log(`Submitted ${result.orderHash}, tx hashes:`, result.txHashes);

// 3. Track status to terminal state
const finalStatus = await sdk.pollStatus(result.orderHash, {
  onStatusChange: (s) => console.log('status:', s.status),
});

console.log('done:', finalStatus.status, finalStatus.txHash);
```

### What `executeSwap` does

Aori returns a plain `QuoteResponse`; the SDK branches on whether it's a native or ERC20 swap (a native quote has no `signingHash`):

| Quote kind          | Action                                                                                                                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native (no `signingHash`) | Chain-switches the wallet, then executes the deposit on-chain via `@aori/aori-ts` (`POST /swap` for the calldata + sends the deposit tx). No approval needed.                          |
| ERC20 (`signingHash`)     | Chain-switches, reads the ERC20 allowance for the Aori settlement contract, does the allowance/USDT-style reset/`maxUint256` dance if needed, signs the EIP-712 order, then `POST /swap`. |

After execution you get back `{ orderHash, signature?, txHashes, isNativeDeposit, depositChainBlockTimeMs }`. If `isNativeDeposit`, wait `2 * depositChainBlockTimeMs` before the first `pollStatus` call (the widget does the same). The Aori contract address used as the approval spender is resolved at runtime from `aori.getChain(...)`.

## Using ethers v6 as an integrator-side adapter

If your codebase is already on ethers and you don't want to import viem in your wallet-construction code, the SDK ships a small adapter at `@aori/usdm-bridge-sdk/ethers`:

```ts
import { UsdmBridgeSdk } from '@aori/usdm-bridge-sdk';
import { ethersSignerToWalletClient } from '@aori/usdm-bridge-sdk/ethers';
import { BrowserProvider } from 'ethers';

const sdk = new UsdmBridgeSdk(usdmBridgeConfig);

const provider = new BrowserProvider(window.ethereum!, 'any');
const signer = await provider.getSigner();
const walletClient = await ethersSignerToWalletClient(signer);

const quote = await sdk.getQuote(/* ... */);
await sdk.executeSwap({ quote, walletClient });
```

A working end-to-end React example is in [`examples/react-6963-ethers/`](./examples/react-6963-ethers/) — same UI as `react-6963`, but with zero `viem` imports in user code.

### What the adapter actually does (and doesn't)

The adapter is a **compatibility shim**, not a viem replacement. Specifically:

- It wraps your ethers `Signer` in a tiny EIP-1193 transport that translates `eth_sendTransaction`, `eth_signTypedData_v4`, `eth_chainId`, `eth_accounts`, and `wallet_switchEthereumChain` into the corresponding ethers calls. Anything else falls through to `signer.provider.send`.
- It then calls viem's `createWalletClient({ transport: custom(shim) })` and returns the resulting `WalletClient` (typed as `SwapWalletClient`) for the SDK to consume.

This means:

|                                                          | Reality                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Can my application code be 100% ethers, no viem imports? | ✅ Yes. That's the whole point of the adapter.                                                                                                                                                                                                                                                                      |
| Does using the adapter remove viem from my bundle?       | ❌ No. The SDK's swap pipeline (`executeSwap`, allowance reads, receipt waits, EIP-712 signing via `@aori/aori-ts`, the Chainalysis sanctions read) is all viem-based internally, and the adapter itself constructs a viem `WalletClient`. Bundle size is roughly the same as the viem-flavored example. |
| Is `ethers` a hard runtime dependency?                   | ❌ Optional peer. Don't install it (and don't import from `/ethers`) and the SDK works fine.                                                                                                                                                                                                                        |
| Is `viem` a hard runtime dependency?                     | ✅ Always. It's the SDK's runtime regardless of which adapter you use.                                                                                                                                                                                                                                              |
| What changes between viem and ethers integration?        | Only the wallet-construction code in your application. The `sdk.bridge({ quote, walletClient, ... })` call site is byte-for-byte identical.                                                                                                                                                                        |

## Status tracking only

If you've already submitted via your own pipeline and just want polling:

```ts
import { UsdmBridgeSdk } from '@aori/usdm-bridge-sdk';

const sdk = new UsdmBridgeSdk({ aoriApiBaseUrl: 'https://api.aori.io' });

const status = await sdk.pollStatus(orderHash, {
  interval: 4000,
  timeout: 300_000,
  onStatusChange: (s) => console.log(s.status),
  onSuccess: (s) => console.log('settled:', s.txHash),
  onFailure: (s) => console.warn('did not settle:', s.status),
  onSettled: (s) => console.log('terminal:', s.status),
  // onComplete: (s) => …  ← legacy alias of onSettled, fires for any terminal state
});
```

Terminal statuses: `COMPLETED`, `SUCCEEDED` (success), `FAILED`, `CANCELLED` (failure). The semantic hooks (`onSuccess` / `onFailure` / `onSettled`) are awaited before `pollStatus` resolves; throws inside them reject the promise. Helpers `isSuccessStatus`, `isFailureStatus`, and `isTerminalStatus` are exported if you want to classify a status string yourself.

## Server-side proxying

In production, keep your Aori API key and any private RPC URLs off the client.

### API proxy (`aoriApiBaseUrl`)

Point `aoriApiBaseUrl` at your own backend route. The SDK sends every quote/swap/status request there instead of directly to Aori.

```ts
new UsdmBridgeSdk({ aoriApiBaseUrl: '/api/aori' /* no apiKey needed */ });
```

Your backend forwards to `https://api.aori.io` with the real `x-api-key` injected from env vars (e.g. `AORI_API_KEY`). A minimal catch-all proxy:

```ts
// pages/api/aori/[...path].ts (Next.js)
const AORI_UPSTREAM = 'https://api.aori.io';

export default async function handler(req, res) {
  const segments = Array.isArray(req.query.path) ? req.query.path.join('/') : req.query.path ?? '';
  const queryString = new URL(req.url, `http://${req.headers.host}`).search;
  const upstream = await fetch(`${AORI_UPSTREAM}/${segments}${queryString}`, {
    method: req.method,
    headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.AORI_API_KEY },
    body: req.method !== 'GET' && req.method !== 'HEAD' ? JSON.stringify(req.body) : undefined,
  });
  res.status(upstream.status).send(await upstream.text());
}
```

Remember that a relative `aoriApiBaseUrl` only works in the browser — backend callers must pass an absolute proxy URL.

### RPC proxy (`rpcOverrides`)

The SDK uses public RPCs by default for ERC20 allowance reads, receipt waits, and the Chainalysis sanctions oracle. Override per-chain:

```ts
new UsdmBridgeSdk({
  rpcOverrides: {
    1: '/api/rpc/1',
    4326: '/api/rpc/4326',
  },
});
```

This is independent of whatever your wallet provider uses for signing/sending — the SDK only uses these for read-side calls.

## Low-level primitives

When you want full control over the orchestration (e.g. interleaving custom UI between approval and deposit), import the standalone helpers and skip `executeSwap`:

```ts
import {
  requestQuote,
  ChainSwitch,
  ensureAllowance,
  signAndSubmit,
  submitSwap,
  pollOrderStatus,
  SdkEnvironment,
} from '@aori/usdm-bridge-sdk';
import { isNativeSwap } from '@aori/aori-ts';

const env = new SdkEnvironment({ aoriApiBaseUrl: 'https://api.aori.io' });
const quote = await requestQuote({ /* ... */ }, { env });

await ChainSwitch(walletClient, /* srcChainId */);

if (isNativeSwap(quote)) {
  // Native: execute the deposit via the SDK's executeSwap (handles POST /swap + tx).
  // (Or use @aori/aori-ts's executeSwap directly with your own TxExecutor.)
} else {
  const aori = await env.getAoriClient();
  const spender = aori.getChain(quote.inputChain)?.address;
  await ensureAllowance({
    walletClient,
    ownerAddress,
    tokenAddress: quote.inputToken,
    spenderAddress: spender,
    chainId: /* srcChainId */,
    amount: BigInt(quote.inputAmount),
    env,
  });
  await signAndSubmit({ quote, userAddress: ownerAddress, walletClient, env });
}

await pollOrderStatus(quote.orderHash, env, { onStatusChange: (s) => console.log(s.status) });
```

## Supported chains

Built-in chain registry (extend via `rpcOverrides`):

| Chain ID | Key       |
| -------- | --------- |
| 1        | ethereum  |
| 10       | optimism  |
| 30       | rootstock |
| 56       | bsc       |
| 143      | monad     |
| 988      | stable    |
| 4326     | megaeth   |
| 8453     | base      |
| 9745     | plasma    |
| 42161    | arbitrum  |

## License

UNLICENSED — same terms as the rest of the Aori widget stack.
