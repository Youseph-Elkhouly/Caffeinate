import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Caffeinate",
    short_name: "Caffeinate",
    description: "Toronto's live cafe leaderboard. One tap finds the best coffee near you, ranked by real votes.",
    start_url: "/?caffeinate=1",
    display: "standalone",
    background_color: "#0E0F1A",
    theme_color: "#0E0F1A",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
