"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { SimulatedBadge } from "./Badge.tsx";

const LINKS = [
  { href: "/", label: "Jobs" },
  { href: "/flow", label: "Money flow" },
  { href: "/kit", label: "Agent kit" },
  { href: "/control", label: "Control" },
  { href: "/stack", label: "Stack" },
] as const;

export function NavLinks({ manufacturers }: { manufacturers: { name: string; simulated: boolean }[] }) {
  const path = usePathname();
  const here = (href: string) => (href === "/" ? path === "/" || path.startsWith("/jobs") : path === href || path.startsWith(`${href}/`));
  return (
    <nav className="nav" aria-label="Main">
      {LINKS.map((l) => (
        <Link key={l.href} className="nav__link" href={l.href} aria-current={here(l.href) ? "page" : undefined}>
          {l.label}
        </Link>
      ))}
      {manufacturers.map((m) => (
        <Link
          key={m.name}
          className="nav__link"
          href={`/m/${encodeURIComponent(m.name)}`}
          aria-current={path === `/m/${encodeURIComponent(m.name)}` ? "page" : undefined}
        >
          {m.name} {m.simulated ? <SimulatedBadge /> : null}
        </Link>
      ))}
    </nav>
  );
}
