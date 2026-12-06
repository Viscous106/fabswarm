"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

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
  // On a phone the row scrolls sideways; keep the current page's link in view (it was off-screen on /control at 390 px, 6 Dec).
  // Only the row's scroll position changes: nothing React renders is touched.
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const keepInView = () => {
      const row = nav.current;
      const cur = row?.querySelector<HTMLElement>('[aria-current="page"]');
      if (!row || !cur || row.scrollWidth <= row.clientWidth) return;
      const r = row.getBoundingClientRect();
      const c = cur.getBoundingClientRect();
      if (c.left < r.left || c.right > r.right) row.scrollLeft += c.left - r.left - (r.width - c.width) / 2; // centre it (the browser clamps)
    };
    keepInView();
    // measure again when the row changes size (a page scrollbar appearing narrows it) and once the web font has widened the links
    let live = true;
    document.fonts?.ready.then(() => live && keepInView());
    const ro = typeof ResizeObserver === "undefined" || !nav.current ? null : new ResizeObserver(keepInView);
    if (ro && nav.current) ro.observe(nav.current);
    return () => {
      live = false;
      ro?.disconnect();
    };
  }, [path]);
  return (
    <nav className="site-nav" aria-label="Main" ref={nav}>
      {LINKS.map((l) => (
        <Link key={l.href} href={l.href} aria-current={here(l.href) ? "page" : undefined}>
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
