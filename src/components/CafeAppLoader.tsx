"use client";

import dynamic from "next/dynamic";

const CafeApp = dynamic(() => import("./CafeApp"), {
  ssr: false,
  loading: () => (
    <div className="grid h-full place-items-center bg-mist">
      <p className="font-display text-2xl font-bold tracking-tight">caffeinate</p>
    </div>
  ),
});

export default function CafeAppLoader() {
  return <CafeApp />;
}
