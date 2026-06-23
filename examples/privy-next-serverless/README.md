# privy-next-serverless — Next.js + Privy with a server-side API key

Production-shaped Next.js 15 App Router demo of `@aori/usdm-bridge-sdk` using:

- **[Privy](https://privy.io)** for wallet auth (embedded wallets, email, Google, external wallets)
- **A serverless Route Handler** at `app/api/aori/[...path]/route.ts` that proxies every Aori API call from the browser, injecting the real API key from a **server-only** env var (`AORI_API_KEY`, no `NEXT_PUBLIC_` prefix). The key is never sent to the client.
- **A serverless RPC proxy** at `app/api/rpc/[chain]/route.ts` so the SDK's read-side RPC (allowance reads + receipt waits) goes through your own endpoints without exposing the URLs to the browser.

If you only need a quick local demo and don't care about the key being visible in the browser, the sibling [`react-6963`](../react-6963/README.md) example is a smaller version that just reads `VITE_AORI_API_KEY` from a client component.

## Architecture

```
┌──────────────────┐   fetch /api/aori/quote          ┌────────────────────────┐   fetch https://api.aori.io/quote
│  Browser         │ ────────────────────────────────▶│  Next.js Route Handler │ ───────────────────────────────────▶ Aori API
│  (UsdmBridgeSdk  │                                  │  app/api/aori/[...path]│      x-api-key: $AORI_API_KEY
│   aoriApiBaseUrl:│ ◀────────────────────────────────│  (Node runtime)        │ ◀───────────────────────────────────
│   '/api/aori')   │       proxied response           └────────────────────────┘
└──────────────────┘
```

The browser-side SDK is configured with `aoriApiBaseUrl: '/api/aori'`, which makes it stop sending the `x-api-key` header itself (see `SdkEnvironment.getAoriHeaders` — when `aoriApiBaseUrl` is set, the SDK assumes a proxy is injecting the key). The catch-all `[...path]` route catches **every** Aori call: the raw `fetch` paths (`POST /quote`, `POST /swap`, `GET /data/status/{orderHash}`) **and** the `@aori/aori-ts` client paths used for EIP-712 signing / native execution (`GET /chains`, `GET /domain`).

## Setup

1. Build the SDK from the repo root (the example links it via `file:../..`):

   ```bash
   npm install
   npm run build
   ```

2. Get a Privy App ID from <https://dashboard.privy.io>.

3. Get an Aori API key from the Aori team.

4. Configure env:

   ```bash
   cp .env.example .env.local
   # edit .env.local and set:
   #   NEXT_PUBLIC_PRIVY_APP_ID=...
   #   AORI_API_KEY=...               ← no NEXT_PUBLIC_ prefix, server-only
   #   <CHAIN>_RPC_URL=...            ← server-only RPC URLs, proxied per chain
   ```

5. Install + run:

   ```bash
   npm install
   npm run dev
   ```

   Open <http://localhost:3000>.

## File layout

```
examples/privy-next-serverless/
├── app/
│   ├── api/
│   │   ├── aori/
│   │   │   └── [...path]/
│   │   │       └── route.ts   # Catch-all Aori proxy, injects x-api-key server-side
│   │   └── rpc/
│   │       └── [chain]/
│   │           └── route.ts   # Per-chain JSON-RPC proxy, keeps RPC URLs server-side
│   ├── layout.tsx             # Root layout, mounts <Providers>
│   ├── providers.tsx          # Client component: <PrivyProvider>
│   ├── page.tsx               # Client component: the demo UI
│   ├── aori.config.ts         # SDK config (aoriApiBaseUrl: '/api/aori', rpcOverrides → /api/rpc)
│   └── globals.css
├── next.config.mjs
├── tsconfig.json
├── package.json
└── .env.example
```

## How the Aori proxy works

`app/api/aori/[...path]/route.ts`:

- Runs on the Node runtime (`export const runtime = 'nodejs'`).
- Reads `process.env.AORI_API_KEY` server-side. Returns `500 { error: 'AORI_API_KEY is not configured…' }` if missing — that's how you'll know if you forgot to set the env var.
- Forwards method, query string, body (streamed), and most client headers to `https://api.aori.io/...`. Hop-by-hop headers and any incoming `x-api-key` / `authorization` / `cookie` are stripped before forwarding.
- Streams the upstream response body back to the browser with the same status code.
- Defaults to the Aori production base URL; override per-environment via `AORI_API_UPSTREAM` if you ever need to point at a staging endpoint.

In real deployments you'd typically also add rate limiting / per-user quotas, origin / CSRF checks, and logging / metrics on this route.

## How the RPC proxy works

`app/api/rpc/[chain]/route.ts` maps a chain id path segment to a server-only `<CHAIN>_RPC_URL` env var and forwards the JSON-RPC POST body upstream. The SDK's `rpcOverrides` (in `aori.config.ts`) point at `/api/rpc/{chainId}`, so allowance reads and receipt waits run through your endpoints with the URLs never leaving the server. Chains without a configured upstream return `501`.

## SDK config (what differs from the simple example)

```ts
// app/aori.config.ts
export const usdmBridgeConfig: UsdmBridgeConfig = {
  aoriApiBaseUrl: '/api/aori',        // ← every quote/swap/status/chains/domain hits the proxy
  rpcOverrides,                        // ← /api/rpc/{chainId} per supported chain
  tokens: { /* ... */ },
};
```

There is **no** `apiKey` field on the client. The SDK's `SdkEnvironment` enforces this:

```ts
// from src/api/environment.ts
if (!this.aoriApiBaseUrl && this.apiKey) {
  headers['x-api-key'] = this.apiKey;
}
```

When `aoriApiBaseUrl` is set, the client never sends `x-api-key`. The proxy is the only thing that knows the key.

## How Privy plugs into the SDK

Privy hands every wallet (embedded or external) an EIP-1193 provider. We wrap it in a viem `WalletClient` and hand that straight to `sdk.bridge`:

```tsx
const { wallets } = useWallets();
const wallet = wallets[0];

await wallet.switchChain(selectedInput.chainId);
const provider = await wallet.getEthereumProvider();

const walletClient = createWalletClient({
  account: wallet.address,
  chain: selectedChain,
  transport: custom(provider),
});

await sdk.bridge({
  quote,
  walletClient,
  onSuccess: (r) => /* run your post-success code here */,
});
```

That's the entire Privy-specific surface area. The same pattern works for any wallet kit (RainbowKit, AppKit, ConnectKit, dynamic.xyz) — they all expose an EIP-1193 provider.

## Notes on App Router

- `app/providers.tsx` is marked `'use client'` because Privy's provider needs the browser runtime.
- `app/page.tsx` is a client component for the same reason (wallet state, signing, etc.).
- `app/api/aori/[...path]/route.ts` and `app/api/rpc/[chain]/route.ts` are the only server-side code. They run on Vercel as Serverless Functions (or on whatever Node host you deploy to).
