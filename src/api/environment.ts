/**
 * Per-instance environment for the SDK. Unlike the widget's module-scoped
 * setters, this is held on each `UsdmBridgeSdk` instance so multiple SDKs can
 * coexist (e.g. one with a proxy, one with a direct API key).
 */

import { Aori } from '@aori/aori-ts';

export const DEFAULT_AORI_API_URL = 'https://api.aori.io';

export interface SdkEnvironmentInit {
  apiKey?: string;
  aoriApiBaseUrl?: string;
  rpcOverrides?: Partial<Record<number, string | string[]>>;
}

export class SdkEnvironment {
  apiKey?: string;
  aoriApiBaseUrl?: string;
  rpcOverrides: Partial<Record<number, string | string[]>>;

  private _aoriClient?: Promise<Aori>;

  constructor(init: SdkEnvironmentInit = {}) {
    this.apiKey = init.apiKey;
    this.aoriApiBaseUrl = init.aoriApiBaseUrl;
    this.rpcOverrides = init.rpcOverrides ?? {};
  }

  /**
   * Base URL for raw `fetch` calls (quote/swap/status). Relative paths are
   * fine here: in the browser they resolve against the page origin, and in Node
   * the integrator is expected to pass an absolute URL.
   */
  getAoriApiUrl(): string {
    return this.aoriApiBaseUrl || DEFAULT_AORI_API_URL;
  }

  /**
   * Absolute base URL for the `@aori/aori-ts` SDK, which builds request URLs
   * via `new URL(path, base)` and therefore requires an absolute origin.
   *  - Absolute config value: used as-is.
   *  - Relative config value: resolved against `window.location.origin` in the
   *    browser; throws in Node so backend callers pass an absolute URL.
   * A trailing slash is enforced so `new URL('quote', base)` resolves to
   * `<base>/quote`.
   */
  getAoriSdkBaseUrl(): string {
    const base = this.getAoriApiUrl();
    let absolute = base;
    if (!/^https?:\/\//i.test(base)) {
      const origin =
        typeof window !== 'undefined' ? window.location?.origin : undefined;
      if (!origin) {
        throw new Error(
          `aoriApiBaseUrl must be an absolute URL outside the browser (got "${base}"). ` +
            `Pass e.g. "https://api.aori.io" or an absolute proxy URL.`,
        );
      }
      absolute = `${origin}${base.startsWith('/') ? '' : '/'}${base}`;
    }
    return absolute.endsWith('/') ? absolute : `${absolute}/`;
  }

  /**
   * Build outgoing headers for raw Aori API calls.
   *
   * When `aoriApiBaseUrl` is set we assume an integrator proxy is injecting the
   * key server-side and we omit `x-api-key`. The key is only sent over the wire
   * when hitting the API directly.
   */
  getAoriHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (!this.aoriApiBaseUrl && this.apiKey) {
      headers['x-api-key'] = this.apiKey;
    }
    return headers;
  }

  /** API key passed to the SDK. Undefined when proxying (the proxy injects it). */
  getAoriSdkApiKey(): string | undefined {
    return this.aoriApiBaseUrl ? undefined : this.apiKey;
  }

  /**
   * Lazily-created, cached `@aori/aori-ts` client used for EIP-712 signing,
   * native execution, and chain/domain lookups (spender address, EIDs). Caches
   * `/chains` + `/domain` on first use.
   */
  getAoriClient(): Promise<Aori> {
    if (!this._aoriClient) {
      this._aoriClient = Aori.create(
        this.getAoriSdkBaseUrl(),
        undefined,
        this.getAoriSdkApiKey(),
      );
    }
    return this._aoriClient;
  }

  /**
   * Resolve RPC URLs for a chain: integrator overrides first, then the
   * `defaultUrls` (from the chain registry) as fallback.
   */
  getRpcUrlsForChain(chainId: number, defaultUrls: string[] = []): string[] {
    const override = this.rpcOverrides[chainId];
    if (!override) return defaultUrls;
    const overrideUrls = Array.isArray(override) ? override : [override];
    return [...overrideUrls, ...defaultUrls];
  }
}
