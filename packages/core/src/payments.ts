// Any 402 payment requirement, shaped like x402 v2 PaymentRequirements: a verifier fee carries
// { jobId, designer } in `extra`, a print quote carries the stricter QuoteExtra (see verifyQuote.ts).
import { z } from "zod";

export const PaymentRequirements = z.strictObject({
  scheme: z.literal("exact"),
  network: z.string().min(1),
  asset: z.string().min(1),
  amount: z.string().regex(/^(0|[1-9][0-9]*)$/, "amount: tinybars as a decimal integer string"),
  payTo: z.string().min(1),
  maxTimeoutSeconds: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  extra: z.record(z.string(), z.unknown()),
});
export type PaymentRequirements = z.infer<typeof PaymentRequirements>;

// The body of a PAYMENT-REQUIRED header (x402 v2).
export interface PaymentRequired {
  x402Version: 2;
  error?: string;
  resource: { url: string; description?: string };
  accepts: PaymentRequirements[];
}
