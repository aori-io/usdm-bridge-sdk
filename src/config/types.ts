import type { WalletScreeningConfig } from '../screening/walletScreening';

export interface TokenRef {
  chainId: number;
  address: string;
}

export interface UsdmBridgeConfig {
  /** Direct Aori API key. Omit and set `aoriApiBaseUrl` to a server-side proxy in production. */
  apiKey?: string;
  /**
   * Base URL for the Aori API.
   *  - Absolute (e.g. `https://api.aori.io` or an absolute proxy URL) is used as-is.
   *  - Relative (e.g. `/api/aori`) is resolved against `window.location.origin`
   *    in the browser; in Node it throws — backend callers must pass an absolute URL.
   */
  aoriApiBaseUrl?: string;
  /** Per-chain RPC URL overrides used by SDK-side public clients (allowance reads, receipt waits, screening). */
  rpcOverrides?: Partial<Record<number, string | string[]>>;

  tokens?: {
    /** Optional default input (sell) token, surfaced via `sdk.config.tokens.defaultBase`. */
    defaultBase?: TokenRef;
    /** Optional default output (buy) token, surfaced via `sdk.config.tokens.defaultQuote`. */
    defaultQuote?: TokenRef;
    /** When set, `getQuote` rejects pairs whose input token is not in this list. */
    supportedInputTokens?: TokenRef[];
    /** When set, `getQuote` rejects pairs whose output token is not in this list. */
    supportedOutputTokens?: TokenRef[];
    /** When set, `getQuote` rejects pairs whose input chain is not in this list. */
    supportedInputChains?: number[];
    /** When set, `getQuote` rejects pairs whose output chain is not in this list. */
    supportedOutputChains?: number[];
  };

  walletScreening?: WalletScreeningConfig;

  settings?: {
    /** @deprecated The Aori `/quote` endpoint has no fee-tolerance field; this is no longer sent. */
    defaultSlippage?: number;
    /** Polling interval (ms) for `pollStatus`. Default 4000. */
    pollingIntervalMs?: number;
    /** Single-quote request timeout (ms) for `getQuote`. Default 15000. */
    quoteTimeoutMs?: number;
    /** Total timeout (ms) for `pollStatus` before giving up. Default 300000. */
    statusTimeoutMs?: number;
  };

  integrator?: {
    id?: number;
    feeRecipient?: string;
    feeAmount?: number;
  };
}
