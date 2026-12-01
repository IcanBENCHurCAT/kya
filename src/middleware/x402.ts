import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MiddlewareHandler } from "hono";
import { AlgorandClient } from "../algorand/client.js";
import { hasValidServiceApiKey } from "./admin-auth.js";
import {
  createConfiguredSupabaseClient,
  isTestEnvironment,
  normalizeTimestampToIso,
  withSupabaseTimeout,
} from "../db/supabase.js";

export interface X402Options {
  priceMicroAlgo?: number;
  receiverAddress?: string;
  treasuryAddress?: string;
  ttlSeconds?: number;
  tag?: string;
  algorandClient?: AlgorandClient;
  skipOnChainVerification?: boolean;
  apiKey?: string;
  supabaseClient?: SupabaseClient | null;
}

export interface PaymentVerificationResult {
  valid: boolean;
  error?: string;
  payerAddress?: string;
}

export async function verifyPaymentTransaction(
  txid: string,
  expectedReceiver: string,
  minPriceMicroAlgo: number,
  client: AlgorandClient
): Promise<PaymentVerificationResult> {
  try {
    const res = await client.getTransactionByID(txid);
    if (!res) {
      return { valid: false, error: "Transaction not found on Algorand network" };
    }

    const tx = (res as any).transaction || (res as any).tx || res;
    if (!tx || typeof tx !== "object") {
      return { valid: false, error: "Invalid transaction payload from indexer" };
    }

    const rawRound =
      tx["confirmed-round"] ?? tx.confirmedRound ?? tx["confirmedRound"] ?? 0;
    const confirmedRound = Number(rawRound);
    // Security: Validate that confirmedRound is a finite, positive integer.
    // In JavaScript, Number("unconfirmed") produces NaN, and `NaN <= 0` evaluates to false,
    // which previously allowed unconfirmed transactions to pass validation.
    if (!Number.isInteger(confirmedRound) || confirmedRound <= 0) {
      return { valid: false, error: "Transaction is not confirmed on-chain" };
    }

    const txType = tx["tx-type"] ?? tx.txType ?? tx.type;
    if (txType !== "pay") {
      return { valid: false, error: `Invalid transaction type '${txType}', expected 'pay'` };
    }

    const payerAddress = tx.sender ?? tx.snd ?? tx["sender"];
    const paymentFields =
      tx["payment-transaction"] ?? tx.paymentTransaction ?? tx.paymentTxnFields ?? tx;
    const receiver = paymentFields?.receiver ?? paymentFields?.rcv;
    const amount = paymentFields?.amount ?? paymentFields?.amt;

    if (!receiver || receiver !== expectedReceiver) {
      return {
        valid: false,
        error: `Transaction receiver '${receiver}' does not match expected address '${expectedReceiver}'`,
      };
    }

    // Security: Validate amount with Number.isInteger to prevent NaN and float comparison bypasses.
    // In JavaScript, `typeof NaN === "number"` is true and `NaN < minPrice` evaluates to false,
    // which previously allowed transactions with NaN amounts to bypass x402 payment requirements.
    if (typeof amount !== "number" || !Number.isInteger(amount) || amount < minPriceMicroAlgo) {
      return {
        valid: false,
        error: `Transaction amount ${amount} microALGO is less than required ${minPriceMicroAlgo} microALGO`,
      };
    }

    return {
      valid: true,
      payerAddress: typeof payerAddress === "string" ? payerAddress : undefined,
    };
  } catch (err: any) {
    return {
      valid: false,
      error: `Failed to verify payment transaction on-chain: ${err?.message || String(err)}`,
    };
  }
}

export interface X402Receipt {
  receiptId: string;
  txid: string;
  payerAddress?: string;
  amountMicroAlgo: number;
  endpoint: string;
  timestamp: string;
}

// Maximum number of redeemed payment receipts stored in memory for replay protection.
// Security: Bound maximum size of redeemed payment receipts cache to prevent uncontrolled memory growth (DoS)
export const MAX_RECEIPTS_CAP = 10000;
const usedTxIds: Map<string, X402Receipt> = new Map();
let configuredX402SupabaseClient: SupabaseClient | null | undefined = undefined;

/**
 * Configure the Supabase client used by x402 replay protection.
 * Pass `null` to disable Supabase persistence or `undefined` to reset to env auto-detection.
 */
export function configureX402ReceiptStore(
  client: SupabaseClient | null | undefined,
): void {
  configuredX402SupabaseClient = client;
}

function getReceiptSupabaseClient(options: X402Options): SupabaseClient | null {
  if (options.supabaseClient !== undefined) {
    return options.supabaseClient;
  }
  if (configuredX402SupabaseClient !== undefined) {
    return configuredX402SupabaseClient;
  }
  if (isTestEnvironment()) {
    return null;
  }
  configuredX402SupabaseClient = createConfiguredSupabaseClient();
  return configuredX402SupabaseClient;
}

function cacheX402Receipt(receipt: X402Receipt): void {
  // Security: Evict oldest receipt entry if capacity is reached to prevent memory exhaustion
  // Performance optimization: Bounded FIFO eviction prevents unbounded memory growth
  // and V8 garbage collection pauses under high micro-payment traffic volume.
  if (usedTxIds.size >= MAX_RECEIPTS_CAP && !usedTxIds.has(receipt.txid)) {
    const oldestKey = usedTxIds.keys().next().value;
    if (oldestKey !== undefined) {
      usedTxIds.delete(oldestKey);
    }
  }
  usedTxIds.set(receipt.txid, receipt);
}

export function resetX402Receipts(): void {
  usedTxIds.clear();
}

export function getX402Receipts(): X402Receipt[] {
  return Array.from(usedTxIds.values());
}

// Optimization: Hoist exempt request paths Set to avoid evaluating chained string equality comparisons on every request.
const EXEMPT_PATHS = new Set([
  "/",
  "/health",
  "/api/v1/health",
  "/.well-known/x402.json",
  "/.well-known/x402",
  "/.well-known/agent-card.json",
]);

export function x402PaymentGate(options: X402Options = {}): MiddlewareHandler {
  const price = options.priceMicroAlgo || 1000;
  const defaultEscrow =
    "W5IRXJWPSXNUJVSN2MOEJGTDGKUGFKUDVPTR5ZQVMDG5O4KYD5M3QPG3TE";
  const receiver =
    options.receiverAddress ||
    options.treasuryAddress ||
    process.env.KYA_TREASURY_ADDRESS ||
    process.env.ESCROW_ADDRESS ||
    defaultEscrow;
  const ttl = options.ttlSeconds || 300;
  const tag = options.tag || "x402-global-challenge";

  return async (c, next) => {
    if (EXEMPT_PATHS.has(c.req.path)) {
      return await next();
    }
    const path = c.req.path;

    // Trusted service-to-service API key bypass (e.g. algo-bounty gateway -> kya-service)
    const authHeader = c.req.header("Authorization") || c.req.header("authorization");
    const configuredApiKey = options.apiKey ?? process.env.KYA_API_KEY;
    if (hasValidServiceApiKey(authHeader, configuredApiKey)) {
      c.header("X-Auth-Mode", "service-api-key");
      return await next();
    }

    const paymentTxId = c.req.header("X-Payment") || c.req.header("x-payment");

    if (!paymentTxId) {
      return c.json(
        {
          error: "Payment Required",
          message: "This endpoint requires an x402 microALGO payment.",
          paymentOffer: {
            priceMicroAlgo: price,
            receiverAddress: receiver,
            expiresInSeconds: ttl,
            tag: tag,
            instructions:
              "Submit payment transaction to receiverAddress and include transaction ID in X-Payment header.",
          },
          priceMicroAlgo: price,
          receiverAddress: receiver,
          expiresInSeconds: ttl,
          tag: tag,
        },
        402,
      );
    }

    // Security: Validate payment transaction ID length and format to prevent payload injection / memory exhaustion
    if (
      typeof paymentTxId !== "string" ||
      paymentTxId.trim().length === 0 ||
      paymentTxId.length > 128 ||
      !/^[a-zA-Z0-9_\-=]+$/.test(paymentTxId)
    ) {
      return c.json(
        {
          error: "Bad Request",
          message: "Invalid transaction ID format",
        },
        400,
      );
    }

    // Replay attack protection: fast-path in-memory check, then Supabase x402_receipts check
    if (usedTxIds.has(paymentTxId)) {
      return c.json(
        {
          error: "Bad Request",
          message: "Transaction ID already redeemed",
        },
        400,
      );
    }

    const receiptDb = getReceiptSupabaseClient(options);
    if (receiptDb) {
      try {
        const lookupRes = await withSupabaseTimeout<any>(
          receiptDb
            .from("x402_receipts")
            .select("receipt_id, txid, payer_address, amount_micro_algo, endpoint, timestamp")
            .eq("txid", paymentTxId)
            .maybeSingle(),
          2000,
        );
        if (lookupRes?.error) {
          console.error("[x402] Supabase receipt lookup failed:", lookupRes.error);
          return c.json(
            {
              error: "Service Unavailable",
              message: "Payment receipt verification unavailable",
            },
            503,
          );
        }
        if (lookupRes?.data) {
          const existing = lookupRes.data;
          cacheX402Receipt({
            receiptId: existing.receipt_id || `receipt_${paymentTxId}`,
            txid: paymentTxId,
            payerAddress: existing.payer_address ?? undefined,
            amountMicroAlgo: Number(existing.amount_micro_algo ?? price),
            endpoint: existing.endpoint || path,
            timestamp: normalizeTimestampToIso(existing.timestamp),
          });
          return c.json(
            {
              error: "Bad Request",
              message: "Transaction ID already redeemed",
            },
            400,
          );
        }
      } catch (err) {
        console.error("[x402] Supabase receipt lookup error:", err);
        return c.json(
          {
            error: "Service Unavailable",
            message: "Payment receipt verification unavailable",
          },
          503,
        );
      }
    }

    let payerAddress: string | undefined;
    const skipVerification =
      options.skipOnChainVerification ??
      (process.env.NODE_ENV === "test" || process.env.VITEST ? !options.algorandClient : false);

    if (!skipVerification) {
      const client = options.algorandClient || new AlgorandClient();
      const verification = await verifyPaymentTransaction(
        paymentTxId,
        receiver,
        price,
        client
      );

      if (!verification.valid) {
        return c.json(
          {
            error: "Payment Required",
            message: verification.error || "Payment transaction verification failed",
            paymentOffer: {
              priceMicroAlgo: price,
              receiverAddress: receiver,
              expiresInSeconds: ttl,
              tag: tag,
              instructions:
                "Submit payment transaction to receiverAddress and include transaction ID in X-Payment header.",
            },
          },
          402
        );
      }

      payerAddress = verification.payerAddress;
    }

    const nowMs = Date.now();
    const receipt: X402Receipt = {
      receiptId: `receipt_${paymentTxId}_${nowMs}`,
      txid: paymentTxId,
      payerAddress,
      amountMicroAlgo: price,
      endpoint: path,
      timestamp: new Date(nowMs).toISOString(),
    };

    if (receiptDb) {
      try {
        const insertRes = await withSupabaseTimeout<any>(
          receiptDb.from("x402_receipts").insert({
            receipt_id: randomUUID(),
            txid: paymentTxId,
            payer_address: payerAddress || "unknown",
            amount_micro_algo: price,
            endpoint: path,
            timestamp: nowMs,
          }),
          2000,
        );
        if (insertRes?.error) {
          if (insertRes.error.code === "23505") {
            return c.json(
              {
                error: "Bad Request",
                message: "Transaction ID already redeemed",
              },
              400,
            );
          }
          console.error("[x402] Supabase receipt persistence failed:", insertRes.error);
          return c.json(
            {
              error: "Service Unavailable",
              message: "Failed to persist payment receipt",
            },
            503,
          );
        }
      } catch (err) {
        console.error("[x402] Supabase receipt persistence error:", err);
        return c.json(
          {
            error: "Service Unavailable",
            message: "Failed to persist payment receipt",
          },
          503,
        );
      }
    }

    cacheX402Receipt(receipt);
    c.header("X-Payment-Receipt", receipt.receiptId);
    return await next();
  };
}
