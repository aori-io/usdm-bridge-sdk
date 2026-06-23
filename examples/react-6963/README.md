# react-6963 — minimal React + EIP-6963 wallet integration

Same UI/flow as `privy-next-serverless`, but rips out the wallet kit:

- **No Privy**, no RainbowKit, no wagmi, no AppKit, no WalletConnect.
- Wallet discovery is done by hand using [EIP-6963 (Multi Injected Provider Discovery)][eip-6963]: ~70 LOC in `src/useEip6963.ts`.
- The user picks a wallet from the discovered list, the page calls `eth_requestAccounts` on its EIP-1193 provider, wraps it in a viem `WalletClient`, and hands that straight to `sdk.bridge`.
- Chain switching uses the SDK's exported `ChainSwitch` primitive, which calls EIP-3326 `wallet_switchEthereumChain` on the same provider.

This is the **shortest possible path** from a fresh React app to a working bridge — useful for understanding exactly what an integrator is responsible for vs. what the SDK does for you.

> **Secrets stay server-side.** The Aori API key and RPC URLs live in non-`VITE_` env vars and are injected by a small proxy plugin running in Vite's dev/preview server (`vite.config.ts` + `dev-proxy.ts`) — nothing secret is inlined into the client bundle. The browser only ever talks to `/api/aori` and `/api/rpc/{chainId}`. **Caveat:** that proxy only exists while Vite's Node server is running (`npm run dev` / `npm run preview`). A static-only `vite build` deploy has no server, so for production you'd host those two routes on your platform's functions — or just use the sibling [`privy-next-serverless`](../privy-next-serverless/README.md) example, which deploys them natively.

[eip-6963]: https://eips.ethereum.org/EIPS/eip-6963

## Why no SDK changes are needed

The SDK is **wallet-kit agnostic**. The only contract is "give me a viem `WalletClient`":

```ts
sdk.bridge({ walletClient, quote, ... })
```

Whatever produces that `WalletClient` — Privy's `wallet.getEthereumProvider()`, an EIP-6963 announcement, a wagmi connector, raw `window.ethereum`, a WalletConnect session — the SDK only ever talks to it through three viem actions:

| What the SDK does                  | viem call             | EIP-1193 method under the hood   |
| ---------------------------------- | --------------------- | -------------------------------- |
| Switch network before each step    | `walletClient.request`| `wallet_switchEthereumChain` (EIP-3326) |
| Send approval / deposit txs        | `sendTransaction`     | `eth_sendTransaction`            |
| Sign the EIP-712 quote             | `signTypedData`       | `eth_signTypedData_v4`           |

All three are standard EIP-1193 methods every browser wallet implements. So **the abstraction line lives at the EIP-1193 provider**, which is exactly where Privy and EIP-6963 both already terminate. There is no `walletMode` config and there shouldn't be: the SDK shouldn't know whether the EIP-1193 provider it's holding came from Privy, MetaMask, Rabby, or your own homebrew wallet.

That's also why these two examples can have wildly different connection layers but **literally identical** `sdk.bridge({...})` call sites.

## What's different vs `privy-next-serverless`

| Concern                  | `react-6963` (this example)                          | `privy-next-serverless`                                                                  |
| ------------------------ | ---------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Stack                    | React 19 + Vite SPA                                  | Next.js App Router                                                                       |
| Wallet kit               | Hand-rolled EIP-6963 hook                            | `@privy-io/react-auth` (managed: embedded wallets, social login, picker UI)              |
| Wallet → provider        | `provider.request({method:'eth_requestAccounts'})`   | `wallet.getEthereumProvider()`                                                            |
| Chain switching          | `ChainSwitch(walletClient, id)` (SDK primitive)      | `wallet.switchChain(id)` (Privy wraps the same RPC)                                       |
| Add chain to wallet      | Wallet's own UX, prompted on first switch attempt    | Pre-listed in Privy `supportedChains`                                                     |
| API key strategy         | `AORI_API_KEY` server-only behind `/api/aori` (Vite dev/preview proxy) | `AORI_API_KEY` server-only behind `/api/aori` (Next route handler)            |
| RPC strategy             | `*_RPC_URL` server-only behind `/api/rpc/{id}` (Vite dev/preview proxy) | `*_RPC_URL` server-only behind `/api/rpc/{id}` (Next route handler)           |
| Server in production     | ❌ static build has no server — host the routes on your platform's functions | ✅ Next.js ships the server runtime                                          |
| Embedded / social wallets| ❌ No — only injected wallets that announce via 6963 | ✅ Yes — Privy creates an embedded wallet for users without one                          |
| External deps for wallet | none (just `viem`)                                   | `@privy-io/react-auth`                                                                    |
| SDK call site            | identical                                            | identical                                                                                 |

The wallet-kit decision is independent from the API-key/RPC decision. Both examples keep secrets server-side; the only real difference is that Next.js gives you a production server runtime out of the box, whereas the Vite proxy here lives in the dev/preview server (you'd move it to platform functions for a static deploy).

## Server-side proxying (how secrets stay off the client)

`vite.config.ts` registers `dev-proxy.ts`, a Vite plugin that adds two routes to Vite's Node dev/preview server:

| Route | Forwards to | Secret source (server-only env) |
| ----- | ----------- | ------------------------------- |
| `/api/aori/*` | `https://api.aori.io/*` with `x-api-key` injected | `AORI_API_KEY` |
| `/api/rpc/{chainId}` | that chain's RPC endpoint | `ETHEREUM_RPC_URL`, `BASE_RPC_URL`, … |

`src/aori.config.ts` sets `aoriApiBaseUrl: '/api/aori'` and `rpcOverrides → /api/rpc/{chainId}`. Because `aoriApiBaseUrl` is set, the SDK stops sending `x-api-key` from the client (see `SdkEnvironment.getAoriHeaders`) — the proxy is the only thing holding the key. None of these vars use the `VITE_` prefix, so Vite never inlines them into the bundle.

## Setup

1. Build the SDK from the repo root (this example links it via `file:../..`):

   ```bash
   npm install
   npm run build
   ```

2. Get an Aori API key from the Aori team.

3. Configure env (all server-only — no `VITE_` prefix):

   ```bash
   cp .env.example .env
   # edit .env and set:
   #   AORI_API_KEY=...
   #   ETHEREUM_RPC_URL=... (and any other chains you bridge from/to)
   ```

   These are read by the Vite dev/preview proxy (`vite.config.ts`) and never
   reach the client bundle. Unset chains fall back to nothing — set the ones
   you use, or the `/api/rpc/{id}` route returns 501 for them.

4. Install + run:

   ```bash
   npm install
   npm run dev
   ```

   Open <http://localhost:3000>. You'll see one button per browser wallet that announced itself via EIP-6963 — typically MetaMask, Rabby, Coinbase Wallet, Phantom (EVM), Brave Wallet, etc. Pick one, approve the connection prompt, and the bridge UI is ready.

## How EIP-6963 discovery works

Two events handle the entire dance:

```ts
// Page → all wallets: "anyone home?"
window.dispatchEvent(new Event('eip6963:requestProvider'));

// Each wallet → page: "yes, here's me + my provider"
window.addEventListener('eip6963:announceProvider', (e) => {
  const { info, provider } = e.detail;
  // info: { uuid, name, icon, rdns }   provider: EIP-1193
});
```

`src/useEip6963.ts` wraps that into a React hook with `connect()` / `disconnect()` and listens for `accountsChanged` / `chainChanged` on the selected provider. That's the entire wallet stack.

## How the WalletClient reaches the SDK

```tsx
const { selected, account, connect } = useEip6963();

// (User picks a wallet from the picker → connect(detail))

const walletClient = createWalletClient({
  account,
  chain: selectedChain,
  transport: custom(selected.provider),    // ← EIP-1193 provider from 6963
});

await ChainSwitch(walletClient, srcChainId);   // SDK primitive

await sdk.bridge({
  quote,
  walletClient,
  onSuccess: (r) => /* run your post-success code here */,
});
```

The wallet-kit-specific surface area for the entire example is `useEip6963.ts`. Swap that file for a wagmi `useConnectorClient`, a Privy `useWallets`, a Dynamic.xyz `useDynamicContext`, etc., and nothing else changes.

## File layout

```
examples/react-6963/
├── index.html              # Vite entry HTML, mounts #root
├── vite.config.ts          # Vite config (port 3000, registers the proxy plugin, excludes SDK from prebundling)
├── dev-proxy.ts            # Vite plugin: /api/aori + /api/rpc proxy (injects key/RPC server-side)
├── tsconfig.json
├── package.json            # No wallet-kit deps. Only react, react-dom, viem, the SDK
├── .env.example
└── src/
    ├── main.tsx            # React entry: createRoot + <App/>  (no <Providers>!)
    ├── App.tsx             # The whole demo UI + wallet picker
    ├── useEip6963.ts       # ~70 LOC EIP-6963 React hook
    ├── aori.config.ts      # SDK config (aoriApiBaseUrl: '/api/aori', rpcOverrides → /api/rpc)
    ├── globals.css
    └── vite-env.d.ts       # Vite client types
```

## Limitations of EIP-6963 vs a wallet kit

EIP-6963 is **discovery only**. It surfaces the EIP-1193 providers already injected by browser-extension wallets. Things it deliberately does NOT give you, that managed kits like Privy / RainbowKit / AppKit do:

- **Embedded wallets** (no extension required, often email/social login).
- **WalletConnect** (mobile wallets via QR).
- **Smart-account / paymaster integration** (account abstraction).
- **Server-side session resumption.**
- **A pre-built picker modal** with branding, ENS, balances, etc.

If your audience won't reliably have a browser-extension wallet, use `privy-next-serverless` (or another wallet kit) instead. The SDK call site is the same.
