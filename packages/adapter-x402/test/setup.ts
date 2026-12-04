// No test may reach a real network: only the local MOCK servers (127.0.0.1) are allowed through fetch.
// (The Hedera SDK client the signer builds is never asked to talk to a node: the payload is only signed.)
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== "127.0.0.1") throw new Error(`test network guard: refused ${url.origin} (only local MOCK servers are allowed)`);
  return realFetch(input, init);
}) as typeof fetch;
