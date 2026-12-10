"use client";

import dynamic from "next/dynamic";

const CafeApp = dynamic(() => import("./CafeApp"), {
  ssr: false,
  loading: () => (
    <div className="grid h-full place-items-center text-latte">
      <p className="font-display text-3xl">☕ Caffeinating Toronto…</p>
    </div>
  ),
});

export default function CafeAppLoader() {
  return <CafeApp />;
}
