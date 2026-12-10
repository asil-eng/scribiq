import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Scribiq",
    short_name: "Scribiq",
    description: "Handwritten notes - unlimited notebooks, works offline.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#ffffff",
    icons: [
      { src: "/scribiq-icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/scribiq-icon.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/scribiq-icon-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
