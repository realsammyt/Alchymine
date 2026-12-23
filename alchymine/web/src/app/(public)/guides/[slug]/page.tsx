import Link from "next/link";
import { notFound } from "next/navigation";
import PublicCount from "@/components/public/PublicCount";
import ShareLink from "@/components/public/ShareLink";
import { guides } from "@/lib/guides";
import { publicMetadata, siteOrigin } from "@/lib/publicSite";
import { exercises } from "./exercises";

type Props = { params: Promise<{ slug: string }> };

export function generateStaticParams() {
  return guides.map(({ slug }) => ({ slug }));
}

export const dynamicParams = false;

function findGuide(slug: string) {
  const guide = guides.find(g => g.slug === slug);
  if (!guide) notFound();
  return guide;
}

export async function generateMetadata({ params }: Props) {
  const guide = findGuide((await params).slug);
  return publicMetadata("/guides/" + guide.slug, guide.title, guide.description);
}

export default async function GuidePage({ params }: Props) {
  const guide = findGuide((await params).slug);
  const content = exercises[guide.starter];
  const next = guides[(guides.indexOf(guide) + 1) % guides.length];
  const url = `${siteOrigin}/guides/${guide.slug}`;
  const structuredData = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Article",
        headline: guide.title,
        description: guide.description,
        url,
        mainEntityOfPage: { "@type": "WebPage", "@id": url },
        image: `${siteOrigin}/share.png`,
        articleSection: guide.topic,
        inLanguage: "en",
        publisher: { "@type": "Organization", name: "Alchymine", url: `${siteOrigin}/` },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Alchymine", item: `${siteOrigin}/` },
          { "@type": "ListItem", position: 2, name: "Field guides", item: `${siteOrigin}/guides` },
          { "@type": "ListItem", position: 3, name: guide.title, item: url },
        ],
      },
    ],
  };

  return (
    <article className="public-width guide-article">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(structuredData).replace(/</g, "\\u003c"),
        }}
      />
      <PublicCount event="guide_view" page={guide.slug} />
      <Link href="/guides" className="public-link">← All field guides</Link>
      <div className="guide-heading">
        <p className="public-kicker">{guide.topic} · {guide.minutes} minutes</p>
        <h1>{guide.title}</h1>
        <p className="public-lede">{content.opening}</p>
      </div>
      <div className="guide-spread">
        <div>
          <ol className="guide-steps">
            {content.steps.map(({ title, body }, i) => (
              <li key={title}>
                <h2><span aria-hidden="true">{i + 1}.</span> {title}</h2>
                <p>{body}</p>
              </li>
            ))}
          </ol>
          <section className="guide-followup">
            <h2>When you look back</h2>
            <p>{content.review}</p>
          </section>
        </div>
        <aside className="guide-notebook">
          <p className="public-kicker">A worked example</p>
          <h2>{content.example.title}</h2>
          <p>{content.example.body}</p>
          <Link className="welcome-button" href={"/purpose#try-" + guide.starter}>Try this in my planner</Link>
          <p className="public-small">Free to use. You can change any detail. If you already have a path, it opens first.</p>
          <ShareLink path={`/guides/${guide.slug}`} label="Share this guide" />
        </aside>
      </div>
      <nav className="guide-end" aria-label="More exercises">
        <span>Another question to try</span>
        <Link className="public-link" href={"/guides/" + next.slug}>{next.question} →</Link>
      </nav>
    </article>
  );
}
