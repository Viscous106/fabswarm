import type { Metadata, Viewport } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import "@fontsource/amatic-sc/400.css";
import "@fontsource/amatic-sc/700.css";
import "@fontsource-variable/cabin/wght.css";
import "./globals.css";
import { SimulatedBadge } from "../components/Badge.tsx";
import { BrandMark } from "../components/Art.tsx";
import { Icon, IconSprite } from "../components/Icons.tsx";
import { LiveRefresh } from "../components/LiveRefresh.tsx";
import { Motion } from "../components/Motion.tsx";
import { NavLinks } from "../components/NavLinks.tsx";
import { checkApiHealth, describeApiProblem } from "../lib/apiProblem.ts";
import { modeText, probeMode } from "../lib/mode.ts";
import { config, loaders } from "../lib/server.ts";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { default: "FabSwarm: a PCB market anyone can check", template: "%s | FabSwarm" },
  authors: [{ name: "Shreyansh Malviya" }, { name: "Yash Virulkar" }],
  description:
    "Designer agents compete for the smallest board that passes the design-rule check. Manufacturers quote from a rate card they publish, and the client agent recomputes every quote before it pays.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#FFF7ED" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  // The self-check: is the market API the thing answering at PCBX_API_URL? One GET /health per render, in parallel.
  const [shell, health, chain] = await Promise.all([loaders.loadShell(), checkApiHealth(config.apiUrl), probeMode(() => loaders.chain())]);
  const apiNote = health.kind === "ok" ? null : describeApiProblem({ apiUrl: config.apiUrl, url: null, status: null, code: null, health });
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
            <Link className="brand" href="/" aria-label="FabSwarm, home">
              <BrandMark />
              FabSwarm
            </Link>
            <NavLinks />
            <LiveRefresh since={shell.lastSeq} />
            <Link className="btn btn-primary header-cta" href="/control">
              Post a job
            </Link>
          </div>
        </header>
        <main id="main">
          {apiNote ? (
            <div className="wrap api-banner-wrap">
              <div className="api-banner" role="status">
                <Icon name="alert" />
                <p>
                  <strong>{apiNote.title}.</strong> {apiNote.body[0]}
                </p>
              </div>
            </div>
          ) : null}
          {children}
        </main>
        <footer className="site-footer">
          <div className="wrap site-footer__inner">
            <p>{modeText(chain, process.env.PCBX_CHAIN_UNITS, config.ensRoot).footer}</p>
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
