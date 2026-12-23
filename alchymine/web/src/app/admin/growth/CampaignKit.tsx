"use client";

import { useId, useState } from "react";
import type { GrowthSummary } from "@/lib/api";
import { guides, type Guide } from "@/lib/guides";
import WeeklyReview, { CAMPAIGN_EVENTS } from "./WeeklyReview";
import { siteOrigin, socialImageAlt, worksheets } from "@/lib/publicSite";

const distribution = {
  partner: {
    label: "Partner",
    note: "Offer a group host one exercise they can use without asking anyone to share a reflection.",
  },
  newsletter: {
    label: "Newsletter",
    note: "Use a publication with permission to reach its readers. A beta request alone is only for an invitation.",
  },
  social: {
    label: "Social",
    note: "Post the exercise where it fits the community rules. Give people something useful before the link.",
  },
  referral: {
    label: "Referral",
    note: "Share the public exercise privately with someone who asked for it. Keep their personal details out of the link.",
  },
};
type Distribution = keyof typeof distribution;

const starters: Record<Guide["starter"], string> = {
  notice:
    "Stuck on “What’s my purpose?” Think of one moment you’d repeat and one you’d change. What mattered to you in both?",
  work: "Curious about a different career? Try 15 minutes of one real task from the job. Which part would you choose to do again?",
  create:
    "Want to make art again? After your next coffee, sketch one object for five minutes. On a busy day, draw just its outline.",
  chapter:
    "When a job or a role ends, what do you actually miss? List what an ordinary day gave you and circle the one part you’d want back.",
  choose:
    "Too many ideas and no idea which to start? Give two of them the same 15 minutes this week. Which one do you catch yourself thinking about?",
  help:
    "Want to help without wearing yourself out? Ask one person what keeps getting in their way. Offer one small thing with a clear end.",
};

function channelDraft(guide: Guide, channel: Distribution, url: string) {
  const prompt = starters[guide.starter];
  switch (channel) {
    case "partner":
      return [
        "Would this fit a 15-minute exercise at your next meeting?",
        prompt,
        "Everyone can choose an action on paper and a day to check back. No one needs to share an answer or create an account. Could we try it once and see where people get stuck?",
        url,
      ].join("\n\n");
    case "newsletter":
      return [
        guide.question,
        prompt,
        "Try this free exercise on paper or use the Alchymine planner without signing up. Set a reminder for next week. When it arrives, ask yourself what you learned and what you’d change.",
        url,
      ].join("\n\n");
    case "referral":
      return [
        "Here’s the exercise you asked for.",
        prompt,
        "You can try it on paper or open the free planner. No signup or reply needed.",
        url,
      ].join("\n\n");
    case "social":
      return prompt + "\n\nTry it free, no signup needed.\n" + url;
  }
}

function CopyDraft({ text, url }: { text: string; url: string }) {
  const [result, setResult] = useState("");
  const [copying, setCopying] = useState(false);

  async function copy(linkOnly: boolean) {
    setCopying(true);
    try {
      await navigator.clipboard.writeText(linkOnly ? url : text);
      setResult(linkOnly ? "Link copied." : "Draft copied. Review it before sharing.");
    } catch {
      setResult("Clipboard unavailable. Select the draft or link above and copy it manually.");
    } finally {
      setCopying(false);
    }
  }

  return (
    <div className="space-y-3 min-w-0">
      <p className="whitespace-pre-line [overflow-wrap:anywhere] select-text bg-bg border border-white/10 rounded-lg p-4">
        {text}
      </p>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <button
          type="button"
          disabled={copying}
          onClick={() => copy(false)}
          className="min-h-11 rounded-lg px-4 bg-primary text-bg font-medium"
        >
          Copy draft
        </button>
        <button
          type="button"
          disabled={copying}
          onClick={() => copy(true)}
          className="min-h-11 text-primary underline underline-offset-4"
        >
          Copy link only
        </button>
      </div>
      <p role="status" aria-label="Draft copy status" className="text-sm text-text/80">
        {result}
      </p>
    </div>
  );
}

export default function CampaignKit({ data }: { data: GrowthSummary | null }) {
  const exerciseId = useId();
  const channelId = useId();
  const [channel, setChannel] = useState<Distribution>("partner");
  const [guide, setGuide] = useState<Guide>(guides[0]);
  // Only public catalog slugs and fixed channel names. No admin URL,
  // per-partner codes or input from a member's plan can enter a draft.
  const url = siteOrigin + "/guides/" + guide.slug + "?via=" + channel;
  const draft = channelDraft(guide, channel, url);
  const field = "w-full min-h-11 rounded-lg bg-bg text-text px-3 border border-white/40";

  return (
    <section
      aria-labelledby="campaign-heading"
      className="rounded-xl border border-primary/30 p-4 sm:p-6 bg-surface space-y-5 min-w-0"
    >
      <div className="space-y-1">
        <h2 id="campaign-heading" className="font-display text-xl text-primary">
          Share a free exercise
        </h2>
        <p className="text-sm text-text/80">
          Pick one audience for a week. You choose where and when to publish.
        </p>
      </div>
      <div className="grid lg:grid-cols-2 gap-5">
        <div className="space-y-4 min-w-0">
          <div className="space-y-1">
            <label htmlFor={exerciseId} className="block">Exercise</label>
            <select
              id={exerciseId}
              className={field}
              value={guide.slug}
              onChange={(event) => {
                const item = guides.find((value) => value.slug === event.target.value);
                if (item) setGuide(item);
              }}
            >
              {guides.map((item) => (
                <option key={item.slug} value={item.slug}>
                  {item.topic} ({item.minutes} min)
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor={channelId} className="block">Channel</label>
            <select
              id={channelId}
              className={field}
              value={channel}
              onChange={(event) => setChannel(event.target.value as Distribution)}
            >
              {Object.entries(distribution).map(([key, item]) => (
                <option key={key} value={key}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>
          <p className="text-sm text-text/80">{distribution[channel].note}</p>
          {channel === "partner" && worksheets && (
            <div>
              <a
                href={worksheets.partner}
                download
                className="inline-flex items-center min-h-11 text-primary underline underline-offset-4"
              >
                Download the partner worksheet (PDF)
              </a>
              <p className="text-sm text-text/80">
                A general five-minute exercise for any group. The QR code opens the planner with the
                partner channel. People can keep their paper answers private.
              </p>
            </div>
          )}
          {channel === "social" && (
            <div>
              <a
                download
                href="/share.png"
                className="inline-flex items-center min-h-11 text-primary underline underline-offset-4"
              >
                Download the social image (PNG)
              </a>
              <p className="text-sm text-text/80">Suggested alt text for the image</p>
              <p className="select-text">{socialImageAlt}</p>
            </div>
          )}
        </div>
        <CopyDraft key={url} text={draft} url={url} />
      </div>
      {data && (
        <div className="space-y-3 border-t border-white/15 pt-4">
          <h3 className="text-text">
            {distribution[channel].label} activity over {data.days} days
          </h3>
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {CAMPAIGN_EVENTS.map(([event, label]) => (
              <div key={event}>
                <dt className="text-sm text-text/80">{label}</dt>
                <dd className="text-2xl tabular-nums">
                  {data.events
                    .reduce(
                      (sum, row) =>
                        row.channel === channel && row.event === event ? sum + row.count : sum,
                      0,
                    )
                    .toLocaleString()}
                </dd>
              </div>
            ))}
          </dl>
          <p className="text-sm text-text/80">
            These counts cover the whole channel, including other guides and repeat actions. You
            can’t trace a person or credit this draft for a signup.
          </p>
          <p className="text-sm text-text/80">
            Ask a willing reader what they tried. If the action felt too big, try a smaller
            example next week.
          </p>
        </div>
      )}
      <WeeklyReview data={data} channel={channel} />
    </section>
  );
}
