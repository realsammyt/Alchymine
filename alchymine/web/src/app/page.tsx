import Landing from "@/components/public/Landing";
import { publicMetadata, siteOrigin } from "@/lib/publicSite";
import "./welcome.css";

export const metadata = publicMetadata("/", "Find your purpose with one small experiment",
  "Start with an ordinary moment and turn it into a personal plan. Try a five-minute action, download your plan and come back to see what you learned.");

export default function LandingPage() {
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({
        "@context": "https://schema.org", "@type": "WebSite", name: "Alchymine", url: siteOrigin + "/",
      }).replace(/</g, "\\u003c") }} />
      <Landing />
    </>
  );
}
