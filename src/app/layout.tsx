import type { Metadata, Viewport } from "next";
import { Fraunces, Inter } from "next/font/google";
import "./globals.css";

const fraunces = Fraunces({ variable: "--font-fraunces", subsets: ["latin"] });
const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Caffeinate · Toronto's live cafe leaderboard",
  description:
    "☕ Toronto's live cafe leaderboard. One tap finds the best coffee near you, ranked by real votes. 🟢 Open-now pins · 💻 Laptop-friendly picks · 📱 TikTok swipe feed",
  icons: { icon: "/icon.svg", apple: "/icon.svg" },
  appleWebApp: { capable: true, title: "Caffeinate", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = { themeColor: "#0E0F1A", width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${fraunces.variable} ${inter.variable} h-full antialiased`}>
      <body className="h-full overflow-hidden">{children}</body>
    </html>
  );
}
