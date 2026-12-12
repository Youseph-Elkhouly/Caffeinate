// App Store screenshots of caffeinate.live at phone size, at 3x: 430×932 → 1290×2796 (6.7") and 440×956 → 1320×2868 (6.9").
import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";

const SITE = process.env.SITE ?? "https://caffeinate.live";
const AT = "43.6532,-79.3832";
const OUT = process.env.OUT ?? "./out";
const SIZES = { "6.7": [430, 932], "6.9": [440, 956] };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  args: ["--hide-scrollbars"],
});

for (const [label, [w, h]] of Object.entries(SIZES)) {
  const dir = `${OUT}/${label}`;
  mkdirSync(dir, { recursive: true });
  const page = await browser.newPage();
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  await page.setUserAgent(
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  );
  const shot = (name) => page.screenshot({ path: `${dir}/${name}.png` });
  const clickText = async (text, tag = "button") => {
    const ok = await page.evaluate(
      (t, tg) => {
        const el = [...document.querySelectorAll(tg)].find((b) => b.textContent.trim().startsWith(t));
        if (el) el.click();
        return !!el;
      },
      text,
      tag,
    );
    if (!ok) console.warn(`no ${tag} "${text}"`);
  };

  await page.goto(`${SITE}/?at=${AT}`, { waitUntil: "networkidle2", timeout: 60000 });
  await wait(4000);
  await shot("1-closest-to-you");

  await clickText("Toronto top 10");
  await wait(1500);
  await shot("2-top-10");

  // A cafe with TikToks on file (Bready, downtown Toronto), opened by its share link.
  await page.goto(`${SITE}/?at=${AT}&cafe=100547496827`, { waitUntil: "networkidle2", timeout: 60000 });
  await wait(5000);
  await shot("3-cafe-page");

  await page.evaluate(() => document.querySelector('button[aria-label="Watch TikToks near you"]')?.click());
  await wait(5000);
  await shot("4-tiktok-feed");

  await page.close();
}
await browser.close();
console.log("done", OUT);
