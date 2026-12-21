"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * The credit balance in the header. The page that drew the header brought its balance (`initial`),
 * so the first page asks for nothing; each later page change asks again (the header itself isn't
 * re-rendered on the way), and a refreshed header brings its own new balance.
 */
export function CreditBadge({ initial }: { initial: number }) {
  const [balance, setBalance] = useState(initial);
  // A new balance from the server (the header drawn again, after a refresh): show it.
  const [given, setGiven] = useState(initial);
  if (initial !== given) {
    setGiven(initial);
    setBalance(initial);
  }
  const path = usePathname();
  // The page the header's balance came with: no need to ask while it is still the one shown.
  const countedFor = useRef(path);
  useEffect(() => {
    if (path === countedFor.current) return;
    countedFor.current = path;
    let stop = false;
    fetch("/api/credits", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { balanceUsd?: number } | null) => {
        if (!stop && typeof j?.balanceUsd === "number") setBalance(j.balanceUsd);
      })
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [path]);
  return (
    <Link href="/credits" className="ss-wavy inline-flex items-center gap-2" data-testid="credit-balance">
      Credits{" "}
      <span className={`rounded-full px-2.5 py-0.5 text-sm font-semibold ${balance < 1 ? "bg-persimmon text-on-persimmon" : "bg-paper text-ink"}`}>${balance.toFixed(2)}</span>
    </Link>
  );
}
