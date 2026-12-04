"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

// The theme's light parallax: layers marked data-speed drift with the scroll. Scroll reveals are pure CSS
// (scroll-driven animations in globals.css), so nothing here touches markup React renders. Skipped when the visitor
// prefers reduced motion.
export function Motion() {
  const path = usePathname();

  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const layers = Array.from(document.querySelectorAll<SVGGElement>("[data-speed]"));
    if (layers.length === 0) return;
    let ticking = false;
    const update = () => {
      const y = window.scrollY || 0;
      if (y < 1200) {
        for (const el of layers) {
          const s = Number.parseFloat(el.dataset.speed ?? "0") || 0;
          el.style.translate = `0 ${(y * s).toFixed(1)}px`;
        }
      }
      ticking = false;
    };
    const onScroll = () => {
      if (!ticking) {
        ticking = true;
        window.requestAnimationFrame(update);
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [path]);

  return null;
}
