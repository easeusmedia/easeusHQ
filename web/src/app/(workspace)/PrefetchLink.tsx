"use client";

import Link from "next/link";
import { useRef, useState, type ComponentProps } from "react";

// A link that loads its whole page the moment you show you're heading there
// (the pointer on it, focus, a touch), so by the click it's already here.
// Until then, nothing: Next's default fetched every visible link's page
// frame in the background, again every 30s, and the sidebar, client bar and
// lists made thousands of server calls a day nobody asked for (Vercel's free
// CPU and invocations). Every internal link in the app is this one.
// The pointer has to rest on it a moment (HOVER_MS): sweeping across the
// client bar or a list loaded every page it passed (4 Dec 2026).
export const HOVER_MS = 150;
export function PrefetchLink({ onMouseEnter, onMouseLeave, onFocus, onTouchStart, ...props }: ComponentProps<typeof Link>) {
  const [hot, setHot] = useState(false);
  const rest = useRef<ReturnType<typeof setTimeout> | null>(null);
  return (
    <Link
      {...props}
      prefetch={hot}
      onMouseEnter={(e) => {
        if (!hot && !rest.current) rest.current = setTimeout(() => setHot(true), HOVER_MS);
        onMouseEnter?.(e);
      }}
      onMouseLeave={(e) => {
        if (rest.current) clearTimeout(rest.current);
        rest.current = null;
        onMouseLeave?.(e);
      }}
      onFocus={(e) => {
        setHot(true);
        onFocus?.(e);
      }}
      onTouchStart={(e) => {
        setHot(true);
        onTouchStart?.(e);
      }}
    />
  );
}
