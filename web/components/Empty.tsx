import type { ReactNode } from "react";
import { EmptyArt } from "./Art.tsx";

// `level={1}` when the empty state is the whole page (404, error), so the page still has its one h1.
export function Empty({ title, children, level = 2 }: { title: string; children: ReactNode; level?: 1 | 2 }) {
  const Heading = level === 1 ? "h1" : "h2";
  return (
    <div className="empty">
      <EmptyArt />
      <Heading className="subheading">{title}</Heading>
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
