// Regenerate the PWA PNG icons from public/icons/icon.svg.
// Usage: node scripts/gen-icons.mjs   (sharp is a devDependency)
import { readFile } from "node:fs/promises";
import sharp from "sharp";

const svgPath = "public/icons/icon.svg";
const svg = await readFile(svgPath);

for (const [file, size] of [
  ["public/icons/icon-192.png", 192],
  ["public/icons/icon-512.png", 512],
  ["public/icons/apple-touch-icon.png", 180],
]) {
  await sharp(svg).resize(size, size).png().toFile(file);
  console.log(file, `${size}x${size}`);
}

// Maskable: the bus shrunk into the centre safe zone (80% of the canvas),
// over a full-bleed background, so Android's circle/squircle masks never crop it.
const background = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
     <rect width="512" height="512" fill="#080b10"/>
   </svg>`
);
const foreground = await sharp(svg).resize(400, 400).png().toBuffer();
await sharp(background)
  .composite([{ input: foreground, left: 56, top: 56 }])
  .png()
  .toFile("public/icons/icon-maskable-512.png");
console.log("public/icons/icon-maskable-512.png 512x512 (maskable)");
