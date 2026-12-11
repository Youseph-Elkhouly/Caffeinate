import type { Metadata } from "next";
import DocPage from "@/components/DocPage";

export const metadata: Metadata = { title: "Privacy · Caffeinate" };

const ISSUES = "https://github.com/Youseph-Elkhouly/Caffeinate/issues";

export default function Privacy() {
  return (
    <DocPage title="Privacy policy" updated="December 10, 2026">
      <p>
        Caffeinate shows Toronto cafes near you, ranked by live votes. It has no ads, does not track you across other apps
        or websites, and never sells data. This page covers the Caffeinate app for iPhone and the website at caffeinate.live.
      </p>

      <h2>What we collect</h2>
      <ul>
        <li>
          <strong>An anonymous ID.</strong> When you first open Caffeinate it creates an anonymous account so your votes count
          once. It has no name, email or phone number attached.
        </li>
        <li>
          <strong>Your votes and tags.</strong> When you vote for a cafe or tag it (for example &ldquo;Quiet&rdquo;), the vote is
          stored with your anonymous ID. Votes are public, but they are tied only to that anonymous ID, never to who you are.
        </li>
        <li>
          <strong>Approximate location.</strong> Our host estimates your city from your internet address so the map can open
          near you. It is used for that request only and not stored.
        </li>
      </ul>

      <h2>What stays on your phone</h2>
      <p>
        If you allow location access, your precise location is used on your device to sort cafes by distance and show walking
        times. It is never sent to our servers.
      </p>

      <h2>Services we use</h2>
      <ul>
        <li>
          <a href="https://supabase.com/privacy">Supabase</a> stores cafes, votes and anonymous IDs.
        </li>
        <li>
          <a href="https://vercel.com/legal/privacy-policy">Vercel</a> hosts the site and estimates approximate location.
        </li>
        <li>
          <a href="https://policies.google.com/privacy">Google</a> provides cafe photos, reviews and Street View. Requests go
          through our server and include only the cafe&rsquo;s name and location, never yours.
        </li>
        <li>
          <a href="https://www.tiktok.com/legal/page/global/privacy-policy/en">TikTok</a> plays videos you choose to watch.
          TikTok&rsquo;s own policy applies inside its player.
        </li>
        <li>
          <a href="https://openfreemap.org">OpenFreeMap</a> serves the map tiles.
        </li>
      </ul>

      <h2>Your choices</h2>
      <ul>
        <li>Undo any vote in the app at any time; it is deleted right away.</li>
        <li>Turn off location access in iOS Settings. Caffeinate still works and shows downtown Toronto or your approximate area.</li>
        <li>
          To delete your anonymous ID and every vote linked to it, <a href={ISSUES}>open a request</a>. We delete it within 30
          days.
        </li>
      </ul>

      <h2>Children</h2>
      <p>Caffeinate is not directed at children under 13 and does not knowingly collect their data.</p>

      <h2>Changes</h2>
      <p>If this policy changes, we update this page and the date at the top.</p>
    </DocPage>
  );
}
