import type { MetadataRoute } from "next";

// Served by Next at /manifest.json and linked from the root layout's metadata.
// Icons are generated from public/icons/icon.svg via `node scripts/gen-icons.mjs`.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Transport — every bus, live",
    short_name: "Transport",
    description:
      "A free, multi-tenant platform connecting commuters to the buses that carry them.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#080b10",
    theme_color: "#080b10",
    lang: "en",
    categories: ["navigation", "travel"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
      { src: "/icons/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
    ],
    shortcuts: [
      {
        name: "Find a bus",
        short_name: "Commuter",
        url: "/commuter",
        icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Driver",
        short_name: "Driver",
        url: "/driver",
        icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Operator console",
        short_name: "Operator",
        url: "/operator",
        icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
    ],
  };
}
