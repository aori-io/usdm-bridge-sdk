import type { SdkEnvironment } from './environment';

/**
 * Normalized order status returned by the poller. Sourced from the Aori
 * `GET /data/status/{orderHash}` response (`status` plus, for received/
 * completed states, `txHash`/`txUrl`).
 */
export interface OrderStatusResult {
  status: string;
  txHash?: string;
  txUrl?: string;
  error?: string;
  timestamp?: number;
}

export interface PollOrderStatusOptions {
  onStatusChange?: (status: OrderStatusResult) => void;
  /**
   * Fires once for any terminal state (success **or** failure). Equivalent to
   * `onSettled`. Kept for backward compatibility — prefer the semantic
   * `onSuccess` / `onFailure` / `onSettled` hooks for new code.
   */
  onComplete?: (status: OrderStatusResult) => void | Promise<void>;
  /** Fires once when the order reaches `COMPLETED`/`SUCCEEDED`. Awaited before the promise resolves. */
  onSuccess?: (status: OrderStatusResult) => void | Promise<void>;
  /** Fires once when the order reaches `FAILED`/`CANCELLED`. Awaited before the promise resolves. */
  onFailure?: (status: OrderStatusResult) => void | Promise<void>;
  /** Fires once on any terminal state. Awaited before the promise resolves. */
  onSettled?: (status: OrderStatusResult) => void | Promise<void>;
  onError?: (error: Error) => void;
  /** Poll interval (ms). Default 4000. */
  interval?: number;
  /** Total polling deadline (ms). Default 300000. */
  timeout?: number;
  /** Abort the poll loop early. */
  signal?: AbortSignal;
}

const SUCCESS_STATUSES = ['COMPLETED', 'SUCCEEDED'] as const;
const FAILURE_STATUSES = ['FAILED', 'CANCELLED'] as const;
const TERMINAL_STATUSES: readonly string[] = [...SUCCESS_STATUSES, ...FAILURE_STATUSES];

/** True when the status string represents a terminal state (any outcome). */
export function isTerminalStatus(status: string): boolean {
  return TERMINAL_STATUSES.includes(status.toUpperCase());
}

/** True when the status string represents a successful settlement. */
export function isSuccessStatus(status: string): boolean {
  return (SUCCESS_STATUSES as readonly string[]).includes(status.toUpperCase());
}

/** True when the status string represents a failed/cancelled settlement. */
export function isFailureStatus(status: string): boolean {
  return (FAILURE_STATUSES as readonly string[]).includes(status.toUpperCase());
}

/**
 * Polls GET /data/status/{orderHash} until a terminal status is reached, the
 * deadline elapses, or the abort signal fires. Tolerates the settlement
 * warm-up window: 404s (order not indexed yet) retry until the deadline, and
 * "not found" 400s retry up to a budget.
 */
export async function pollOrderStatus(
  orderHash: string,
  env: SdkEnvironment,
  options: PollOrderStatusOptions = {},
): Promise<OrderStatusResult> {
  const {
    onStatusChange,
    onComplete,
    onSuccess,
    onFailure,
    onSettled,
    onError,
    interval = 4_000,
    timeout = 300_000,
    signal,
  } = options;

  const baseUrl = env.getAoriApiUrl();

  let lastStatus: string | null = null;
  const startTime = Date.now();
  let consecutiveErrorCount = 0;
  const MAX_CONSECUTIVE_ERRORS = 8;
  let consecutive400Count = 0;
  const MAX_CONSECUTIVE_400 = 10;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  return new Promise<OrderStatusResult>((resolve, reject) => {
    const checkStatus = async (): Promise<void> => {
      try {
        if (signal?.aborted) {
          if (timeoutId) clearTimeout(timeoutId);
          reject(new DOMException('Polling aborted', 'AbortError'));
          return;
        }

        if (Date.now() - startTime > timeout) {
          if (timeoutId) clearTimeout(timeoutId);
          const error = new Error('Order status polling timed out');
          onError?.(error);
          reject(error);
          return;
        }

        const response = await fetch(`${baseUrl}/data/status/${orderHash}`, {
          headers: env.getAoriHeaders(),
          signal,
        });

        if (response.status === 404) {
          // Order not indexed yet (deposit still mining) — keep polling.
          timeoutId = setTimeout(checkStatus, interval);
          return;
        }

        if (response.status === 400) {
          const body = await response.text();
          if (body.includes('expired')) {
            if (timeoutId) clearTimeout(timeoutId);
            const err = new Error('Order expired or not found');
            onError?.(err);
            reject(err);
            return;
          }
          if (body.includes('not found')) {
            if (++consecutive400Count >= MAX_CONSECUTIVE_400) {
              if (timeoutId) clearTimeout(timeoutId);
              const err = new Error('Order expired or not found');
              onError?.(err);
              reject(err);
              return;
            }
            timeoutId = setTimeout(checkStatus, interval);
            return;
          }
          throw new Error(`Failed to fetch order status: ${body}`);
        }

        if (!response.ok) {
          throw new Error(`Failed to fetch order status: ${await response.text()}`);
        }

        const status = (await response.json()) as OrderStatusResult;

        if (!status || typeof status !== 'object' || !status.status) {
          throw new Error(`Invalid status response format: ${JSON.stringify(status)}`);
        }

        consecutiveErrorCount = 0;
        consecutive400Count = 0;

        const normalized = status.status.toUpperCase();

        if (normalized !== lastStatus) {
          lastStatus = normalized;
          onStatusChange?.(status);
        }

        if (TERMINAL_STATUSES.includes(normalized)) {
          if (timeoutId) clearTimeout(timeoutId);
          try {
            if (isSuccessStatus(normalized)) {
              await onSuccess?.(status);
            } else {
              await onFailure?.(status);
            }
            await onSettled?.(status);
            await onComplete?.(status);
          } catch (hookError) {
            const err = hookError instanceof Error ? hookError : new Error(String(hookError));
            onError?.(err);
            reject(err);
            return;
          }
          resolve(status);
          return;
        }

        timeoutId = setTimeout(checkStatus, interval);
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          if (timeoutId) clearTimeout(timeoutId);
          reject(error);
          return;
        }

        if (++consecutiveErrorCount >= MAX_CONSECUTIVE_ERRORS) {
          if (timeoutId) clearTimeout(timeoutId);
          const err = error instanceof Error ? error : new Error(String(error));
          onError?.(err);
          reject(err);
          return;
        }

        timeoutId = setTimeout(checkStatus, interval);
      }
    };

    void checkStatus();
  });
}
