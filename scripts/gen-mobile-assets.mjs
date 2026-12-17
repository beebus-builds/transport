// Generate the source assets Capacitor needs:
//   resources/icon.png    1024x1024  -> npx capacitor-assets generate (Play/App icons)
//   resources/splash.png  2732x2732  -> splash screens (logo centered on brand bg)
// Run: node scripts/gen-mobile-assets.mjs && npx capacitor-assets generate
import { mkdir } from "node:fs/promises";
import sharp from "sharp";

await mkdir("resources", { recursive: true });

// App icon source: full-bleed bus artwork at 1024px (stores' source size).
await sharp("public/icons/icon.svg").resize(1024, 1024).png().toFile("resources/icon.png");
console.log("resources/icon.png 1024x1024");

// Splash source: icon centered on the brand background (#080b10, matches
// manifest theme_color), padded to the 2732px canvas @capacitor/assets wants.
const bg = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="2732" height="2732">
     <rect width="512" height="512" fill="#080b10" transform="scale(5.3359375)"/>
   </svg>`
);
const logo = await sharp("public/icons/icon.svg").resize(1024, 1024).png().toBuffer();
await sharp(bg)
  .composite([{ input: logo, left: 854, top: 854 }])
  .png()
  .toFile("resources/splash.png");
console.log("resources/splash.png 2732x2732");
