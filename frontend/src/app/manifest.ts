import { PRODUCT_NAME } from "@shared/index";
import { type MetadataRoute } from "next";

// The installable app (ADR-0023, decision 4). One pair of colours, white,
// whatever the device's theme (ADR-0028, decision 9: the splash of an
// installed app stays white). The file is served as /manifest.webmanifest, which the proxy's
// matcher leaves out, so a browser reads it with no session.
const manifest = (): MetadataRoute.Manifest => ({
  id: "/",
  name: PRODUCT_NAME,
  short_name: PRODUCT_NAME,
  description: "Collaborative notes that stay in sync.",
  start_url: "/",
  scope: "/",
  display: "standalone",
  // The menu of the installed app's Dock icon: a new document, in a window of
  // its own.
  shortcuts: [
    {
      name: "New document",
      url: "/documents/new",
      icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png" }],
    },
  ],
  theme_color: "#ffffff",
  background_color: "#ffffff",
  icons: [
    {
      src: "/icon-192.png",
      sizes: "192x192",
      type: "image/png",
      purpose: "any",
    },
    {
      src: "/icon-512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "any",
    },
    {
      src: "/icon-maskable-512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "maskable",
    },
  ],
});

export default manifest;
