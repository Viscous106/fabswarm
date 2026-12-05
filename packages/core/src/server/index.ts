// Server side of the 402 payment flow, for the verifier (POST /verify) and the manufacturers (POST /print).
// Same header names, encoding and settlement rule as x402 v2: the resource is delivered, and the payment
// consumed, only when the handler succeeds. In phase 1 the PaymentVerifierPort is the local ledger; in
// phase 2 the x402 facilitator. Imported as "@fabswarm/core/server" so browser code never pulls in Hono.
//
//   no PAYMENT-SIGNATURE         → 402 + PAYMENT-REQUIRED { x402Version: 2, resource, accepts: [req] }
//   signature the verifier likes → handler runs; on 2xx/3xx the payment is consumed and PAYMENT-RESPONSE set
//   handler fails (>= 400)       → no PAYMENT-RESPONSE, payment stays usable, so the same reference can retry
//   reference already consumed   → the response it bought is replayed (same requirements only); the handler does
//                                   not run again. Presented for different requirements: a fresh 402, never a replay
//   reference still in flight    → 409 PAYMENT_PENDING
//   bad or unverified signature  → fresh 402, with `error` saying why
//   service can't quote          → that status + { code } (e.g. 409 JOB_NOT_FINALIZED)
import type { Context, MiddlewareHandler } from "hono";
import { hashJson } from "../canonical.ts";
import { decodeHeader, encodeHeader, HEADERS } from "../pay402.ts";
import type { PaymentRequired, PaymentRequirements } from "../payments.ts";
import type { PaymentVerifierPort } from "../ports.ts";

export interface PaidEnv {
  Variables: { payment: { paymentRef: string; requirements: PaymentRequirements } };
}

// The response a payment reference bought, replayed if the same reference comes back for the SAME requirements.
export interface StoredResponse {
  quoteHash: string; // hashJson(requirements) it was bought with
  status: number;
  contentType: string;
  body: string;
}

// Which payment references this service has consumed. x402 settles a payment once; so does this.
export interface PaymentClaims {
  claim(paymentRef: string): Promise<"fresh" | "pending" | StoredResponse>;
  release(paymentRef: string): Promise<void>;
  complete(paymentRef: string, response: StoredResponse): Promise<void>;
}

export class MemoryClaims implements PaymentClaims {
  private readonly refs = new Map<string, "pending" | StoredResponse>();

  async claim(paymentRef: string): Promise<"fresh" | "pending" | StoredResponse> {
    const current = this.refs.get(paymentRef);
    if (current !== undefined) return current;
    this.refs.set(paymentRef, "pending");
    return "fresh";
  }

  async release(paymentRef: string): Promise<void> {
    if (this.refs.get(paymentRef) === "pending") this.refs.delete(paymentRef);
  }

  async complete(paymentRef: string, response: StoredResponse): Promise<void> {
    this.refs.set(paymentRef, response);
  }
}

export interface RequirePaymentOptions {
  // Must give the same requirements for the same request: the paid retry is checked against a fresh call.
  // Cheap preconditions (job finalized, designer revealed) belong here, so they fail before money is asked for.
  // An error object refuses to quote: its code (and optional human-readable message) go back as JSON with the status.
  getRequirements(c: Context): Promise<PaymentRequirements | { status: 400 | 404 | 409; code: string; message?: string }>;
  verifier: PaymentVerifierPort;
  claims: PaymentClaims;
}

// A payment gate supplied by an adapter (e.g. x402 on Tachi through the buyer's AgentWallet), for a seller app to run on its
// paid route instead of requirePayment. `middleware` must behave like requirePayment (402 challenge, claims, deliver
// only on success) and set c.get("payment"); `refOf` is the paymentRef it will hand the handler for a PAYMENT-SIGNATURE
// header, or null, so the app can recognise "the same payment again" before the gate runs.
export interface PaymentGate {
  middleware(getRequirements: RequirePaymentOptions["getRequirements"]): MiddlewareHandler<PaidEnv>;
  refOf(signatureHeader: string): string | null;
}

export function requirePayment(o: RequirePaymentOptions): MiddlewareHandler<PaidEnv> {
  return async (c, next) => {
    const r = await o.getRequirements(c);
    if ("code" in r && "status" in r) return c.json(r.message ? { code: r.code, message: r.message } : { code: r.code }, r.status);
    const req = r as PaymentRequirements;

    const challenge = (error?: string) => {
      const body: PaymentRequired = { x402Version: 2, resource: { url: c.req.url }, accepts: [req], ...(error ? { error } : {}) };
      c.header(HEADERS.required, encodeHeader(body));
      return c.json({ code: error ?? "PAYMENT_REQUIRED" }, 402);
    };

    const sig = c.req.header(HEADERS.signature);
    if (!sig) return challenge();
    let paymentRef: string;
    try {
      const decoded = decodeHeader<{ paymentRef?: unknown }>(sig);
      if (!decoded || typeof decoded !== "object" || typeof decoded.paymentRef !== "string" || !decoded.paymentRef) throw new Error();
      paymentRef = decoded.paymentRef;
    } catch {
      return challenge("INVALID_PAYMENT");
    }

    const receipt = encodeHeader({ success: true, transactionId: paymentRef, network: req.network });
    const claim = await o.claims.claim(paymentRef);
    if (claim === "pending") return c.json({ code: "PAYMENT_PENDING" }, 409);
    if (claim !== "fresh") {
      if (claim.quoteHash !== hashJson(req)) {
        // Consumed by a different request: never replay someone else's response. Let the verifier say why it does
        // not fit these requirements; if it somehow does, the reference is simply spent.
        const v = await o.verifier.verify(paymentRef, req);
        return challenge(v.ok ? "PAYMENT_USED" : (v.reason ?? "PAYMENT_REJECTED"));
      }
      return new Response(claim.body, { status: claim.status, headers: { "content-type": claim.contentType, [HEADERS.response]: receipt } });
    }

    try {
      const v = await o.verifier.verify(paymentRef, req);
      if (!v.ok) {
        await o.claims.release(paymentRef);
        return challenge(v.reason ?? "PAYMENT_REJECTED");
      }
      c.set("payment", { paymentRef, requirements: req });
      await next();
      const res = c.res;
      if (res.status >= 400) {
        await o.claims.release(paymentRef);
        return;
      }
      res.headers.set(HEADERS.response, receipt);
      await o.claims.complete(paymentRef, {
        quoteHash: hashJson(req),
        status: res.status,
        contentType: res.headers.get("content-type") ?? "application/json",
        body: await res.clone().text(),
      });
    } catch (e) {
      await o.claims.release(paymentRef);
      throw e;
    }
  };
}
