import type { MetadataRoute } from "next";
import { publicPages } from "@/lib/pageLayout";
import { guides } from "@/lib/guides";
import { siteOrigin } from "@/lib/publicSite";

export default function sitemap(): MetadataRoute.Sitemap {
  return [...publicPages, ...guides.map((guide) => "/guides/" + guide.slug)].map((path) => ({
    url: siteOrigin + path,
  }));
}
