import type { MetadataRoute } from "next";
import { siteOrigin } from "@/lib/publicSite";

export default function robots(): MetadataRoute.Robots {
  // App screens carry noindex. They need to be crawlable for a crawler to see it.
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/mcp/"] },
    sitemap: siteOrigin + "/sitemap.xml",
  };
}
