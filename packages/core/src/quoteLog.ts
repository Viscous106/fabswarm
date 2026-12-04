// The client agent's signed verdict on a quote (HLD §6.6): "I refused sim's quote because AMOUNT" or
// "I accepted mill's". The API stores it with the signature, so anyone reading the event log can re-verify it.
import { z } from "zod";
import { hashJson, type Hex } from "./canonical.ts";
import { EvmAddress } from "./schemas.ts";

export const QUOTE_LOG_TYPE = "fabswarm.quoteLog.v1";

const uint = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const QuoteLogEntry = z.strictObject({
  jobId: uint,
  manufacturer: z.string().min(1).max(255),
  ok: z.boolean(),
  amount: z.string().max(40), // as quoted, even when malformed
  expected: uint,
  reasons: z.array(z.string().max(40)).max(20),
  signer: EvmAddress,
  ts: uint, // unix seconds; makes two identical verdicts two distinct logs
});
export type QuoteLogEntry = z.infer<typeof QuoteLogEntry>;

// What the agent signs (EIP-191 personal_sign over these 32 bytes). The type tag means a signature over a
// quote log can never be mistaken for a signature over anything else.
export function quoteLogDigest(entry: QuoteLogEntry): Hex {
  return hashJson({ type: QUOTE_LOG_TYPE, ...entry });
}
