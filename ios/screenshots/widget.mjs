import puppeteer from "puppeteer-core";
import { pathToFileURL } from "node:url";
const b = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
for (const [label, [w, h]] of Object.entries({ "6.7": [430, 932], "6.9": [440, 956] })) {
  const p = await b.newPage();
  await p.setViewport({ width: w, height: h, deviceScaleFactor: 3 });
  await p.goto(pathToFileURL("widget.html").href);
  await p.evaluate((w, h) => { document.body.style.width = w + "px"; document.body.style.height = h + "px"; }, w, h);
  await p.screenshot({ path: `out/${label}/5-widget.png` });
}
await b.close();
