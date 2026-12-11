import Link from "next/link";

// Plain text pages (privacy policy, support). The body never scrolls (the map app fills it), so the page does.
export default function DocPage({ title, updated, children }: { title: string; updated?: string; children: React.ReactNode }) {
  return (
    <div className="h-full overflow-y-auto bg-paper">
      <main className="mx-auto max-w-[680px] px-5 pb-[max(4rem,env(safe-area-inset-bottom))] pt-[max(2rem,env(safe-area-inset-top))] leading-relaxed">
        <Link href="/" className="chip font-medium">
          ← Caffeinate
        </Link>
        <h1 className="mt-8 font-display text-[2.2rem] font-bold leading-[1.05] tracking-[-0.035em]">{title}</h1>
        {updated && <p className="mt-2 font-mono text-xs text-ink-2">Last updated {updated}</p>}
        <div className="mt-8 space-y-5 text-[15px] [&_a]:text-red [&_a]:underline [&_h2]:mt-10 [&_h2]:font-display [&_h2]:text-xl [&_h2]:font-bold [&_h2]:tracking-tight [&_li]:ml-5 [&_li]:list-disc [&_ul]:space-y-2">
          {children}
        </div>
      </main>
    </div>
  );
}
