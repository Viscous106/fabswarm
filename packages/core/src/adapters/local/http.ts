// Shared HTTP plumbing for the phase-1 adapters. A non-2xx answer with { code } becomes RemoteError, so
// callers can switch on the same codes the API and (in phase 2) the contract use.
export class RemoteError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number) {
    super(`${code} (HTTP ${status})`);
    this.code = code;
    this.status = status;
  }
}

export class Http {
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;

  constructor(base: string, fetchImpl: typeof fetch = fetch) {
    this.base = base.replace(/\/+$/, "");
    this.fetchImpl = fetchImpl;
  }

  async get<T>(path: string): Promise<T> {
    return this.read<T>(await this.fetchImpl(this.base + path));
  }

  // Like get, but a 404 reads as null.
  async getOrNull<T>(path: string): Promise<T | null> {
    const res = await this.fetchImpl(this.base + path);
    if (res.status === 404) return null;
    return this.read<T>(res);
  }

  async getBytes(path: string): Promise<Uint8Array> {
    const res = await this.fetchImpl(this.base + path);
    if (!res.ok) await this.read(res); // throws RemoteError with the API's code
    return new Uint8Array(await res.arrayBuffer());
  }

  async postBytes<T>(path: string, bytes: Uint8Array): Promise<T> {
    const res = await this.fetchImpl(this.base + path, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes as RequestInit["body"] });
    return this.read<T>(res);
  }

  async post<T>(path: string, body: unknown): Promise<T> {
    const res = await this.fetchImpl(this.base + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return this.read<T>(res);
  }

  private async read<T>(res: Response): Promise<T> {
    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new RemoteError("BAD_RESPONSE", res.status);
      }
    }
    if (!res.ok) {
      const code = data && typeof data === "object" && "code" in data ? String((data as { code: unknown }).code) : "HTTP_ERROR";
      throw new RemoteError(code, res.status);
    }
    return data as T;
  }
}

export const seg = encodeURIComponent;
