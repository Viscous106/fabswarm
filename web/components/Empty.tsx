import type { ReactNode } from "react";
import { describeApiProblem, type ApiProblem } from "../lib/apiProblemText.ts";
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

// Shown when a page could not read the API: what was asked, what came back, and the likely fix (lib/apiProblem.ts).
// Without a problem it is the plain "not reachable" case.
export function ApiDown({ apiUrl, problem }: { apiUrl: string; problem?: ApiProblem }) {
  const text = describeApiProblem(problem ?? { apiUrl, url: null, status: null, code: null, health: { kind: "none" } });
  return (
    <div className="empty empty--down api-down" role="alert">
      <h2 className="subheading">{text.title}</h2>
      {text.body.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {text.commands.map((cmd) => (
        <pre key={cmd} className="mono">
          {cmd}
        </pre>
      ))}
    </div>
  );
}
