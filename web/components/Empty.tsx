import type { ReactNode } from "react";
import { EmptyArt } from "./Art.tsx";

export function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="empty">
      <EmptyArt />
      <h2 className="subheading">{title}</h2>
      {children}
    </div>
  );
}

// Shown when the API cannot be reached: say what to start, not what failed.
export function ApiDown({ apiUrl }: { apiUrl: string }) {
  return (
    <div className="empty empty--down" role="alert">
      <h2 className="subheading">The API is not reachable at {apiUrl}</h2>
      <p>Start it, then reload. This page reads everything live from it.</p>
      <pre className="mono">
        {"PCBX_DEV_FAUCET=1 PCBX_VERIFIER_ADDRESS=0x00000000000000000000000000000000000000fe pnpm -F @pcbx/api start"}
      </pre>
      <p className="small muted">
        Using another address? Set <code>PCBX_API_URL</code> where this site runs.
      </p>
    </div>
  );
}
