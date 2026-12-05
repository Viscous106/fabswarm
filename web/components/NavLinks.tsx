"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

// The manufacturer names (with their SIMULATED badges) live in the footer and on the home page, so the header
// stays as short as the theme's: six places and one call to action.
const LINKS = [
  { href: "/", label: "Jobs" },
  { href: "/boards", label: "Boards" },
  { href: "/flow", label: "Money flow" },
  { href: "/kit", label: "Agent kit" },
  { href: "/stack", label: "Stack" },
  { href: "/control", label: "Control" },
] as const;

export function NavLinks() {
  const path = usePathname();
  const here = (href: string) => (href === "/" ? path === "/" || path.startsWith("/jobs") : path === href || path.startsWith(`${href}/`));
  return (
    <nav className="site-nav" aria-label="Main">
      {LINKS.map((l) => (
        <Link key={l.href} href={l.href} aria-current={here(l.href) ? "page" : undefined}>
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
