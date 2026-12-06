// The control panel's kit context: the API's ports in phase 1, the chain's board and payments in chain mode (the same
// chainPortsFromEnv the services use, signed with the client key). Files and the registry stay on the API either way.
// Server-side only: the key is an argument here and goes nowhere else.
import { chainModeFromEnv, chainPortsFromEnv } from "@fabswarm/adapter-evm";
import { createCtx, type KitCtx } from "@fabswarm/agent-kit";
import { HttpFiles, HttpRegistry, withApiToken } from "@fabswarm/core";

export async function clientCtx(o: { apiUrl: string; env: Readonly<Record<string, string | undefined>>; key: `0x${string}`; home: string }): Promise<KitCtx> {
  if (!chainModeFromEnv(o.env)) return createCtx({ apiUrl: o.apiUrl, key: o.key, home: o.home });
  const chain = await chainPortsFromEnv(o.env, { key: o.key });
  // PrintEscrow / Ratings next to the board (PCBX_ESCROW_ADDRESS / PCBX_RATINGS_ADDRESS): the payments above already LOCK the print
  // when the escrow is set, so the kit must hold the escrow to release it, and the ratings to rate (6 Dec test ISS-008).
  return createCtx({
    apiUrl: o.apiUrl, key: o.key, home: o.home, network: chain.network, asset: chain.asset,
    ...(chain.escrow ? { escrow: chain.escrow } : {}), ...(chain.ratings ? { ratings: chain.ratings } : {}),
    ports: { board: chain.board, payments: chain.payments, files: new HttpFiles(o.apiUrl, withApiToken(fetch, o.apiUrl, o.env.PCBX_API_TOKEN)), registry: new HttpRegistry(o.apiUrl) },
  });
}
