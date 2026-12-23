import Link from "next/link";
import ShareLink from "@/components/public/ShareLink";
import { guides } from "@/lib/guides";
import { publicMetadata, worksheets } from "@/lib/publicSite";

export const metadata = publicMetadata(
  "/guides",
  "Free field guides to purpose, work and change",
  "Six short exercises to try on paper or in the free planner: finding direction, changing work, creating, new chapters, choosing and helping.",
);

export default function GuidesPage() {
  return (
    <div className="public-width">
      <div className="guide-cover">
        <p className="public-kicker">Field guides</p>
        <h1>Something to try today</h1>
        <p>
          Choose the question that feels closest. You can use these exercises with a pen and paper,
          or take an example into the free planner.
        </p>
        {worksheets && (
          <p className="mt-3">
            <a className="public-link" href={worksheets.reader} download>
              Download the one-page worksheet (PDF)
            </a>
          </p>
        )}
      </div>
      <ol className="guide-index">
        {guides.map((guide, i) => (
          <li key={guide.slug}>
            <Link href={"/guides/" + guide.slug}>
              <span className="guide-number" aria-hidden="true">
                0{i + 1}
              </span>
              <div>
                <p className="public-kicker">
                  {guide.topic} · {guide.minutes} minutes
                </p>
                <h2>{guide.title}</h2>
                <p>{guide.description}</p>
              </div>
              <span className="guide-arrow" aria-hidden="true">
                ↗
              </span>
            </Link>
          </li>
        ))}
      </ol>
      <details className="guide-handout">
        <summary>Read the five-minute worksheet here</summary>
        <h2>One thing worth trying</h2>
        <p>
          Think of something you did recently. Which part would you repeat? Write a word or two
          about what mattered to you in that moment.
        </p>
        <p>
          Pick a time and a small action. For example, “I loved showing my neighbour how to fix a
          bike. I like teaching. After lunch on Friday, I’ll write a three-step guide to patching a
          tyre.” What could you do on a busy day?
        </p>
        <p>
          Choose a day next week to look back. What surprised you? Decide whether to keep going,
          adjust it or let it go. If you didn’t get to it, what would make it easier to start?
        </p>
      </details>
      <div className="guide-end">
        <Link href="/purpose" className="welcome-button">
          Make my own plan
        </Link>
        <ShareLink path="/guides" label="Share these guides" />
      </div>
    </div>
  );
}
