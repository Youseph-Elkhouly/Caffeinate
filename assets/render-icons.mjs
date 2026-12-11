// Renders the App Store icon and launch splash from the Caffeinate cup logo (public/icon.svg).
// Usage: node assets/render-icons.mjs
import sharp from "sharp";

const CUP = `
  <g transform="translate(1 1)">
    <path d="M17 15c-2.2-3 2.2-4.2 0-7.5M25 15c-2.2-3 2.2-4.2 0-7.5" fill="none" stroke="#D7261E" stroke-width="2.6" stroke-linecap="round"/>
    <path d="M35 23.5h2a5 5 0 0 1 0 10h-2" fill="none" stroke="#17140F" stroke-width="3.4"/>
    <path d="M8 19h27v13a10 10 0 0 1-10 10h-7A10 10 0 0 1 8 32z" fill="#17140F"/>
    <circle cx="16.5" cy="28" r="1.7" fill="#FFFFFF"/>
    <circle cx="26.5" cy="28" r="1.7" fill="#FFFFFF"/>
    <path d="M19 32.2q2.5 2.6 5 0" fill="none" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round"/>
    <circle cx="13.2" cy="31.6" r="1.6" fill="#D7261E" opacity=".85"/>
    <circle cx="29.8" cy="31.6" r="1.6" fill="#D7261E" opacity=".85"/>
  </g>`;

// The cup's drawn area is about 35 units square, centred near (26, 25.5). `share` is how much of the
// image it fills.
const svg = (share, px) => {
  const size = 35 / share;
  const x = 26 - size / 2;
  const y = 25.5 - size / 2;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="${x} ${y} ${size} ${size}"><rect x="${x}" y="${y}" width="${size}" height="${size}" fill="#FFFFFF"/>${CUP}</svg>`,
  );
};

const out = (px, share, file) =>
  sharp(svg(share, px))
    .flatten({ background: "#ffffff" })
    .removeAlpha()
    .png()
    .toFile(file);

const ios = "ios/App/App/Assets.xcassets";
await out(1024, 0.6, `${ios}/AppIcon.appiconset/AppIcon-512@2x.png`);
await out(1024, 0.6, "assets/icon-1024.png");
for (const f of ["splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"]) await out(2732, 0.16, `${ios}/Splash.imageset/${f}`);
console.log("icons rendered");
