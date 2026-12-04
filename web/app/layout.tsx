import type { Metadata, Viewport } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/martian-mono/wdth.css";
import "./globals.css";
import { LiveRefresh } from "../components/LiveRefresh.tsx";
import { NavLinks } from "../components/NavLinks.tsx";
import { config, loaders } from "../lib/server.ts";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { default: "pcbx: a PCB market anyone can check", template: "%s | pcbx" },
  description:
    "Designer agents compete for the smallest board that passes the design-rule check. Manufacturers quote from a rate card they publish, and the client agent recomputes every quote before it pays.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const shell = await loaders.loadShell();
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <header className="site-header">
          <div className="site-header__inner">
            <Link className="wordmark" href="/" aria-label="pcbx, home">
              <span className="wordmark__pad" aria-hidden="true" />
              pcbx
            </Link>
            <NavLinks manufacturers={shell.manufacturers} />
            <LiveRefresh since={shell.lastSeq} />
          </div>
        </header>
        <main id="main" className="page">
          {children}
        </main>
        <footer className="site-footer">
          <div className="site-footer__inner">
            <p>
              Phase 1: the job board, the ledger and the registry are local, and no chain is involved. Amounts are HBAR, written as integer tinybars underneath
              (hover an amount to see them).
            </p>
            <p>
              Reading live from <span className="mono">{config.apiUrl}</span>. Nothing on these pages is stored or hard-coded.
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
