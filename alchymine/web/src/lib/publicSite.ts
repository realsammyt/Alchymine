import type { Metadata } from "next";

function publicOrigin() {
  const address = new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://alchymine.com");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(address.hostname);
  if (
    address.username ||
    address.password ||
    address.pathname !== "/" ||
    address.search ||
    address.hash ||
    (address.protocol !== "https:" && !(local && address.protocol === "http:"))
  ) {
    throw new Error(
      "NEXT_PUBLIC_SITE_URL must be an HTTPS origin without credentials, path or query.",
    );
  }
  return address.origin;
}

export const siteOrigin = publicOrigin();
export const socialImageAlt =
  "A path through the mountains at dawn. Alchymine, find a direction that feels like yours.";

// The printed URLs and QR codes point at one host. Don't route readers on
// another installation to it without the operator choosing to do that.
export const worksheets =
  siteOrigin === "https://alchymine.com"
    ? { reader: "/purpose-worksheet.pdf", partner: "/partner-worksheet.pdf" }
    : null;

export function publicMetadata(path: string, headline: string, description: string): Metadata {
  const title = headline + " | Alchymine";
  const image = {
    url: siteOrigin + "/share.png",
    width: 1200,
    height: 630,
    alt: socialImageAlt,
  };
  return {
    title,
    description,
    alternates: { canonical: siteOrigin + path },
    robots: { index: true, follow: true },
    openGraph: {
      title,
      description,
      url: siteOrigin + path,
      siteName: "Alchymine",
      type: path.startsWith("/guides/") ? "article" : "website",
      images: [image],
    },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}
