"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/lib/AuthContext";
import { deviceCopy } from "@/lib/purposeStorage";
import PublicCount from "./PublicCount";

const examples = [
  {
    name: "Finding community",
    moment: "I was new once. I still remember the person who saved me a seat.",
    direction: "I want to help newcomers feel like they belong.",
    action: "At Thursday’s class, I’ll arrive five minutes early and welcome someone I haven’t met.",
    question: "What made the conversation easier for either of us?",
  },
  {
    name: "Changing work",
    moment: "The best part of my job is explaining a tricky task to a new teammate.",
    direction: "I’d like to explore teaching before I change careers.",
    action: "After lunch on Tuesday, I’ll turn one confusing task into a short guide and ask a colleague to try it.",
    question: "Did I enjoy making the guide, answering questions, or both?",
  },
  {
    name: "Making time to create",
    moment: "I drew on the back of a receipt while I waited for the bus. I’d forgotten how much I missed it.",
    direction: "I want to make drawing part of my ordinary day again.",
    action: "After breakfast, I’ll draw one object on the table for five minutes. On a busy day, I’ll draw just its outline.",
    question: "What did I notice that I usually rush past?",
  },
];

export function LandingGate({ children }: { children: ReactNode }) {
  const { user, isLoading } = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (!isLoading && user) router.replace("/dashboard");
  }, [user, isLoading, router]);

  if (user) return null;
  return (
    <div className="welcome">
      {!isLoading && <PublicCount event="landing_view" />}
      {children}
    </div>
  );
}

export function HeroPurposeLink() {
  const [hasPath, setHasPath] = useState(false);
  useEffect(() => {
    setHasPath(deviceCopy() !== null);
  }, []);

  return (
    <>
      <Link className="welcome-button" href="/purpose">
        {hasPath ? "Return to my path" : "Explore my purpose"}
        <svg viewBox="0 0 24 24" width="21" height="21" stroke="currentColor" strokeWidth="1.7" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="10" /><path d="m16.5 7.5-3 6-6 3 3-6z" />
        </svg>
      </Link>
      <small>{hasPath ? "A path is saved in this browser." : "Free to try. No account or assessment needed."}</small>
    </>
  );
}

export function LandingExample() {
  const [selected, setSelected] = useState(0);
  const item = examples[selected];
  return (
    <section id="how-it-works" className="welcome-section welcome-example" aria-labelledby="example-heading">
      <div>
        <h2 id="example-heading">How it works</h2>
        <p>Start with something you noticed. Choose a direction to explore and a small way to try it. Come back to see what you learned. After a few tries, look across them for what keeps coming back.</p>
        <fieldset>
          <legend>Explore an example</legend>
          {examples.map((example, i) => (
            <label key={example.name}>
              <input className="sr-only" type="radio" name="example" checked={i === selected} onChange={() => setSelected(i)} />
              <span>{example.name}</span>
            </label>
          ))}
        </fieldset>
      </div>
      <div className="welcome-page" aria-live="polite" aria-atomic="true">
        <blockquote>“{item.moment}”</blockquote>
        <dl>
          <dt>My direction</dt><dd>{item.direction}</dd>
          <dt>This week</dt><dd>{item.action}</dd>
          <dt>When I look back</dt><dd>{item.question}</dd>
        </dl>
        <Link className="welcome-link" href="/purpose">Try it with my own example</Link>
      </div>
    </section>
  );
}
