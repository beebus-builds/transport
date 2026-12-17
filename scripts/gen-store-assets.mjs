// Store listing artwork that can be generated from the brand icon:
//   store-assets/icon-512.png          Play Store icon (512x512)
//   store-assets/feature-graphic.png   Play Store feature graphic (1024x500)
// Screenshots cannot be generated — capture real ones from a device or
// emulator (see MOBILE.md).
// Usage: node scripts/gen-store-assets.mjs   (sharp is a devDependency)
import { mkdir } from "node:fs/promises";
import sharp from "sharp";

await mkdir("store-assets", { recursive: true });

await sharp("public/icons/icon.svg").resize(512, 512).png().toFile("store-assets/icon-512.png");
console.log("store-assets/icon-512.png 512x512");

const logo = await sharp("public/icons/icon.svg").resize(340, 340).png().toBuffer();
const graphic = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="500">
     <rect width="1024" height="500" fill="#080b10"/>
     <circle cx="880" cy="60" r="260" fill="#22c55e" opacity="0.08"/>
     <circle cx="120" cy="470" r="220" fill="#38bdf8" opacity="0.07"/>
     <text x="472" y="238" font-family="DejaVu Sans, Arial, sans-serif" font-size="72" font-weight="700" fill="#e9eff6">Transport</text>
     <text x="474" y="302" font-family="DejaVu Sans, Arial, sans-serif" font-size="34" fill="#22c55e">every bus, live</text>
     <text x="474" y="352" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" fill="#9db0c3">Live bus tracking for riders, drivers and operators</text>
   </svg>`
);
await sharp(graphic)
  .composite([{ input: logo, left: 72, top: 80 }])
  .png()
  .toFile("store-assets/feature-graphic.png");
console.log("store-assets/feature-graphic.png 1024x500");
