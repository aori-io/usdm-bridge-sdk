import type { UsdmBridgeConfig } from '@aori/usdm-bridge-sdk';

// ── Input tokens the user can pick from ──────────────────────────────────────
//
// Add to / remove from this array to change what shows up in the dropdown.
// The SDK's `tokens.supportedInputTokens` allow-list is derived from it, so
// `getQuote` will reject anything you haven't explicitly listed here.
//
// If you add a new chain id, also add the matching `viem/chains` import in
// `VIEM_CHAINS_BY_ID` inside `App.tsx`, otherwise viem won't know how to
// build the WalletClient or pre-switch the wallet to it. The user's wallet
// itself only needs the chain present in its own networks list (most modern
// wallets will offer to add it via `wallet_addEthereumChain` on first use).

export interface InputTokenOption {
  chainId: number;
  address: `0x${string}`;
  symbol: string;
  decimals: number;
  /** Short human label for the dropdown (e.g. "USDC · Base"). */
  label: string;
}

export const INPUT_TOKENS: InputTokenOption[] = [
  { chainId: 8453,  address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', symbol: 'USDC', decimals: 6, label: 'USDC · Base' },
  { chainId: 1,     address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', symbol: 'USDC', decimals: 6, label: 'USDC · Ethereum' },
  { chainId: 42161, address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', symbol: 'USDC', decimals: 6, label: 'USDC · Arbitrum' },
  { chainId: 10,    address: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', symbol: 'USDC', decimals: 6, label: 'USDC · Optimism' },
  { chainId: 143,   address: '0x754704Bc059F8C67012fEd69BC8A327a5aafb603', symbol: 'USDC', decimals: 6, label: 'USDC · Monad' },
];

export const DEFAULT_INPUT: InputTokenOption = INPUT_TOKENS[0]!;

// ── Output (fixed: USDM on MegaETH) ──────────────────────────────────────────

export const USDM_MEGAETH  = '0xFAfDdbb3FC7688494971a79cc65DCa3EF82079E7' as const;
export const DST_CHAIN_ID  = 4326;
export const USDM_DECIMALS = 18;

// ── Bridge SDK config ────────────────────────────────────────────────────────
//
// This example talks ONLY to its own origin: the Aori API key and the RPC URLs
// live server-side and are injected by the Vite dev/preview proxy plugin (see
// `vite.config.ts` + `dev-proxy.ts`). Nothing secret is inlined into the client
// bundle.
//
//   - `aoriApiBaseUrl: '/api/aori'` → every quote/swap/status/chains/domain
//     call hits our proxy, which adds `x-api-key` from the server-only
//     `AORI_API_KEY` env var. Because `aoriApiBaseUrl` is set, the SDK does NOT
//     send the key from the client.
//   - `rpcOverrides` → `/api/rpc/{chainId}` so allowance reads + receipt waits
//     are forwarded to private RPC URLs server-side, never exposed to the page.
//
// NOTE: the proxy runs in Vite's Node server (`vite dev` / `vite preview`). A
// static-only `vite build` deploy has no server — host the two routes on your
// platform's functions for production, or use the privy-next-serverless example.

const ORIGIN = typeof window !== 'undefined' ? window.location.origin : '';
const rpcOverrides: Record<number, string> = Object.fromEntries(
  [1, 10, 143, DST_CHAIN_ID, 8453, 42161].map((id) => [id, `${ORIGIN}/api/rpc/${id}`]),
);

export const usdmBridgeConfig: UsdmBridgeConfig = {
  aoriApiBaseUrl: '/api/aori',
  rpcOverrides,
  tokens: {
    supportedInputTokens:  INPUT_TOKENS.map((t) => ({ chainId: t.chainId, address: t.address })),
    supportedOutputTokens: [{ chainId: DST_CHAIN_ID, address: USDM_MEGAETH }],
  },
};
