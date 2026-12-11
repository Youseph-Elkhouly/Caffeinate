import type { Metadata } from "next";
import Link from "next/link";
import DocPage from "@/components/DocPage";

export const metadata: Metadata = { title: "Support · Caffeinate" };

const ISSUES = "https://github.com/Youseph-Elkhouly/Caffeinate/issues";

export default function Support() {
  return (
    <DocPage title="Support">
      <p>
        Found a bug, a cafe that&rsquo;s missing or closed, or the wrong TikToks on a cafe? <a href={ISSUES}>Tell us here</a>{" "}
        and we&rsquo;ll fix it.
      </p>

      <h2>Common questions</h2>
      <p>
        <strong>How are cafes ranked?</strong> Your city&rsquo;s top 10 (for example &ldquo;Montréal top 10&rdquo;) counts votes
        from everyone using Caffeinate there, with a boost for votes from the last 24 hours. Pick a tag like &ldquo;Laptop-friendly&rdquo; to rank by that instead.
      </p>
      <p>
        <strong>Do I need an account?</strong> No. Caffeinate gives you an anonymous ID so each person gets one vote per cafe.
      </p>
      <p>
        <strong>Why does the map show downtown Toronto?</strong> Caffeinate covers Canada. If you&rsquo;re outside Canada, or
        it can&rsquo;t tell where you are, it opens at Union Station in downtown Toronto, with % Arabica as our pick. Turn on location in iOS Settings → Caffeinate to see
        cafes near you, or pan the map to any Canadian city.
      </p>
      <p>
        <strong>Where do the cafes come from?</strong> <a href="https://www.openstreetmap.org">OpenStreetMap</a>. Photos and
        reviews come from Google; videos are public TikToks that mention the cafe.
      </p>
      <p>
        <strong>How do I undo a vote?</strong> Open the cafe and tap &ldquo;You voted · Undo&rdquo;.
      </p>

      <h2>Privacy</h2>
      <p>
        Read the <Link href="/privacy">privacy policy</Link>.
      </p>
    </DocPage>
  );
}
