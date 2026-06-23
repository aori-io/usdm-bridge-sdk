/**
 * Aori API types. Re-exported from `@aori/aori-ts` so the rest of the SDK has a
 * single import site and we can layer SDK-specific aliases on top if needed.
 */

export type {
  QuoteRequest,
  QuoteResponse,
  ERC20QuoteResponse,
  NativeQuoteResponse,
  SwapRequest,
  SwapResponse,
  OrderStatus,
  OrderDetails,
  ChainInfo,
  DomainInfo,
} from '@aori/aori-ts';
