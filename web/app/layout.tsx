import type { Metadata, Viewport } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import "@fontsource/amatic-sc/400.css";
import "@fontsource/amatic-sc/700.css";
import "@fontsource-variable/cabin/wght.css";
import "./globals.css";
import { SimulatedBadge } from "../components/Badge.tsx";
import { BrandMark } from "../components/Art.tsx";
import { IconSprite } from "../components/Icons.tsx";
import { LiveRefresh } from "../components/LiveRefresh.tsx";
import { Motion } from "../components/Motion.tsx";
import { NavLinks } from "../components/NavLinks.tsx";
import { config, loaders } from "../lib/server.ts";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { default: "pcbx: a PCB market anyone can check", template: "%s | pcbx" },
  authors: [{ name: "Shreyansh Malviya" }, { name: "Yash Virulkar" }],
  description:
    "Designer agents compete for the smallest board that passes the design-rule check. Manufacturers quote from a rate card they publish, and the client agent recomputes every quote before it pays.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#FFF7ED" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const shell = await loaders.loadShell();
  return (
    <html lang="en">
      <body>
        <IconSprite />
        <Motion />
        <a className="skip-link" href="#main">
          Skip to main content
        </a>
        <header className="site-header">
          <div className="wrap site-header__inner">
            <Link className="brand" href="/" aria-label="pcbx, home">
              <BrandMark />
              pcbx
            </Link>
            <NavLinks />
            <LiveRefresh since={shell.lastSeq} />
            <Link className="btn btn-primary header-cta" href="/control">
              Post a job
            </Link>
          </div>
        </header>
        <main id="main">{children}</main>
        <footer className="site-footer">
          <div className="wrap site-footer__inner">
            <p>
              Phase 1: the job board, the ledger and the registry are local, and no chain is involved. Amounts are HBAR, written as integer tinybars underneath
              (hover an amount to see them).
            </p>
            {shell.manufacturers.length > 0 ? (
              <p className="site-footer__names">
                Manufacturers:{" "}
                {shell.manufacturers.map((m, i) => (
                  <span key={m.name}>
                    {i > 0 ? ", " : ""}
                    <Link href={`/m/${encodeURIComponent(m.name)}`}>{m.name}</Link>
                    {m.simulated ? (
                      <>
                        {" "}
                        <SimulatedBadge />
                      </>
                    ) : null}
                  </span>
                ))}
              </p>
            ) : null}
            <p>
              Reading live from <span className="mono">{config.apiUrl}</span>. Nothing on these pages is stored or hard-coded.
            </p>
            <p className="site-footer__credit">Built by Shreyansh Malviya and Yash Virulkar.</p>
          </div>
        </footer>
      </body>
    </html>
  );
}
