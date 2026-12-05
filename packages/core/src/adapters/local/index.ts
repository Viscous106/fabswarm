// Phase-1 adapters: the three ports implemented as HTTP clients of services/api.
// Phase 2 adds Hedera adapters and phase 3 an ENS adapter next to these; callers keep using the ports.
import { hashJson, type Hex } from "../../canonical.ts";
import type { PaymentRequirements } from "../../payments.ts";
import type { Address, BoardEvent, FilesPort, JobBoardPort, JobView, PaymentsPort, PaymentVerifierPort, RegistryPort, TxRef } from "../../ports.ts";
import { Http, seg } from "./http.ts";

export { RemoteError, withApiToken } from "./http.ts";

export class HttpJobBoard implements JobBoardPort {
  private readonly http: Http;
  constructor(apiUrl: string, fetchImpl: typeof fetch = fetch) {
    this.http = new Http(apiUrl, fetchImpl);
  }

  postJob(p: { client: Address; draftHash: Hex; rulesHash: Hex; bounty: number; commitDl: number; revealDl: number; scoreDl: number }) {
    return this.http.post<{ jobId: number } & TxRef>("/jobs", p);
  }
  commit(p: { jobId: number; designer: Address; commitment: Hex }) {
    const { jobId, ...body } = p;
    return this.http.post<TxRef>(`/jobs/${jobId}/commit`, body);
  }
  reveal(p: { jobId: number; designer: Address; layoutHash: Hex; salt: Hex }) {
    const { jobId, ...body } = p;
    return this.http.post<TxRef>(`/jobs/${jobId}/reveal`, body);
  }
  postScore(p: { jobId: number; designer: Address; pass: boolean; areaMm2: number; reportHash: Hex; verifier: Address }) {
    const { jobId, ...body } = p;
    return this.http.post<TxRef>(`/jobs/${jobId}/score`, body);
  }
  finalize(p: { jobId: number; caller: Address }) {
    return this.http.post<{ winner: Address | null } & TxRef>(`/jobs/${p.jobId}/finalize`, { caller: p.caller });
  }
  refund(p: { jobId: number; caller: Address }) {
    return this.http.post<TxRef>(`/jobs/${p.jobId}/refund`, { caller: p.caller });
  }
  markPrinting(p: { jobId: number; manufacturer: Address; paymentRef: string }) {
    const { jobId, ...body } = p;
    return this.http.post<TxRef>(`/jobs/${jobId}/printing`, body);
  }
  markDone(p: { jobId: number; manufacturer: Address; photoHash: Hex }) {
    const { jobId, ...body } = p;
    return this.http.post<TxRef>(`/jobs/${jobId}/done`, body);
  }
  getJob(jobId: number) {
    return this.http.get<JobView>(`/jobs/${jobId}`);
  }
  listJobs() {
    return this.http.get<JobView[]>("/jobs");
  }
  // The API serves the log in pages; the port promises everything after sinceSeq.
  async events(sinceSeq: number) {
    const all: BoardEvent[] = [];
    let since = sinceSeq;
    for (;;) {
      const page = await this.http.get<BoardEvent[]>(`/events?since=${since}&limit=${EVENTS_PAGE}`);
      all.push(...page);
      if (page.length < EVENTS_PAGE) return all;
      since = page[page.length - 1]!.seq;
    }
  }
}

const EVENTS_PAGE = 1000;

export class HttpFiles implements FilesPort {
  private readonly http: Http;
  constructor(apiUrl: string, fetchImpl: typeof fetch = fetch) {
    this.http = new Http(apiUrl, fetchImpl);
  }

  async put(bytes: Uint8Array) {
    return (await this.http.postBytes<{ hash: Hex }>("/files", bytes)).hash;
  }
  get(hash: Hex) {
    return this.http.getBytes(`/files/${seg(hash)}`);
  }
}

export class HttpRegistry implements RegistryPort {
  private readonly http: Http;
  constructor(apiUrl: string, fetchImpl: typeof fetch = fetch) {
    this.http = new Http(apiUrl, fetchImpl);
  }

  async getText(name: string, key: string) {
    return (await this.http.getOrNull<{ value: string }>(`/registry/${seg(name)}/text/${seg(key)}`))?.value ?? null;
  }
  async getAddress(name: string) {
    return (await this.http.getOrNull<{ address: Address }>(`/registry/${seg(name)}/address`))?.address ?? null;
  }
  textHistory(name: string, key: string) {
    return this.http.get<{ block: number; value: string }[]>(`/registry/${seg(name)}/history/${seg(key)}`);
  }
  async currentBlock(name: string, key: string) {
    return (await this.http.getOrNull<{ block: number }>(`/registry/${seg(name)}/text/${seg(key)}`))?.block ?? 0;
  }
}

// Pays a 402 requirement with a ledger transfer whose memo binds it to exactly those requirements.
export class LedgerPayments implements PaymentsPort {
  private readonly http: Http;
  constructor(apiUrl: string, fetchImpl: typeof fetch = fetch) {
    this.http = new Http(apiUrl, fetchImpl);
  }

  async pay(req: PaymentRequirements, payer: Address) {
    const jobId = typeof req.extra.jobId === "number" ? req.extra.jobId : 0;
    const { txId } = await this.http.post<{ txId: string }>("/ledger/transfer", {
      from: payer,
      to: req.payTo,
      amount: Number(req.amount),
      reason: "402-payment",
      memo: { jobId, quoteHash: hashJson(req) },
    });
    return { paymentRef: txId };
  }
}

// The seller's check: is paymentRef a real transfer of exactly req.amount to req.payTo for exactly req?
export class LedgerVerifier implements PaymentVerifierPort {
  private readonly http: Http;
  constructor(apiUrl: string, fetchImpl: typeof fetch = fetch) {
    this.http = new Http(apiUrl, fetchImpl);
  }

  async verify(paymentRef: string, req: PaymentRequirements): Promise<{ ok: boolean; reason?: string }> {
    const tx = await this.http.getOrNull<{ to: string; amount: number; memo: { quoteHash?: string } | null }>(`/ledger/tx/${seg(paymentRef)}`);
    if (!tx) return { ok: false, reason: "NO_TX" };
    if (tx.memo?.quoteHash !== hashJson(req)) return { ok: false, reason: "QUOTE_HASH" };
    if (tx.to !== account(req.payTo)) return { ok: false, reason: "PAY_TO" };
    if (tx.amount !== Number(req.amount)) return { ok: false, reason: "AMOUNT" };
    return { ok: true };
  }
}

const account = (a: string) => (/^0x[0-9a-fA-F]{40}$/.test(a) ? a.toLowerCase() : a);
