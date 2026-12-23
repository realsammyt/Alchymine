"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/lib/AuthContext";
import WaitlistForm from "./WaitlistForm";
import PublicCount from "./PublicCount";
import { PublicFooter } from "./PublicShell";
import { guides } from "@/lib/guides";
import { deviceCopy } from "@/lib/purposeStorage";
import PublicHeader from "./PublicHeader";
import { SystemIcon } from "@/components/shared/Icons";

const systems = [
  ["brain", "Personalized Intelligence", "What comes naturally to me?", "Explore personality traits and strengths. Use numerology and astrology as optional prompts for reflection."],
  ["leaf", "Ethical Healing", "What would help me feel supported?", "Choose a practice by the time you have. Read the evidence and cautions before deciding whether to try it."],
  ["chart", "Generational Wealth", "What can I make room for?", "Work through a budget or compare debt payoff plans using calculations you can inspect."],
  ["palette", "Creative Development", "What do I want to make?", "Try a different medium, make a first draft or plan the next step of a project."],
  ["telescope", "Perspective Enhancement", "What else might be true?", "Look at a decision from another angle and test an assumption you’ve been carrying."],
];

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

function Example() {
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

function Invitations() {
  return (
    <section className="welcome-section welcome-invite" id="access">
      <div>
        <h2>Have an invitation?</h2>
        <p>Use your invitation code to create a profile and save your path across devices.</p>
        <Link className="welcome-link" href="/signup" prefetch={false}>Create account</Link>
      </div>
      <div>
        <h2>Join the waitlist</h2>
        <p>Request a beta invitation. The purpose exercise is open to everyone.</p>
        <WaitlistForm />
      </div>
    </section>
  );
}
export default function Landing() {
  const { user, isLoading } = useAuth();
  const [hasPath, setHasPath] = useState(false);
  const router = useRouter();
  useEffect(() => {
    if (!isLoading && user) router.replace("/dashboard");
    else setHasPath(deviceCopy() !== null);
  }, [user, isLoading, router]);

  if (user) return null;
  return (
    <div className="welcome">
      {!isLoading && <PublicCount event="landing_view" />}
      <PublicHeader landing />
      <main id="main-content">
        <section className="welcome-hero">
          <div className="welcome-art" aria-hidden="true" />
          <div className="welcome-copy">
            <h1>Find a direction that feels like yours.</h1>
            <p>A sense of purpose can start with one ordinary moment. Turn yours into a small experiment to try this week.</p>
            <Link className="welcome-button" href="/purpose">
              {hasPath ? "Return to my path" : "Explore my purpose"}
              <svg viewBox="0 0 24 24" width="21" height="21" stroke="currentColor" strokeWidth="1.7" fill="none" aria-hidden="true">
                <circle cx="12" cy="12" r="10" /><path d="m16.5 7.5-3 6-6 3 3-6z" />
              </svg>
            </Link>
            <small>{hasPath ? "A path is saved in this browser." : "Free to try. No account or assessment needed."}</small>
          </div>
        </section>
        <Example />
        <section className="welcome-section welcome-guides" aria-labelledby="guide-heading">
          <div>
            <h2 id="guide-heading">Start with a question</h2>
            <p>Each free guide gives you an exercise you can try on paper today.</p>
            <Link className="welcome-link" href="/guides">Browse the guides</Link>
          </div>
          <ul>{guides.map(guide => (
            <li key={guide.slug}>
              <Link href={"/guides/" + guide.slug}>
                <span>{guide.question}</span><span aria-hidden="true">↗</span>
              </Link>
            </li>
          ))}</ul>
        </section>
        <section id="five-systems" className="welcome-section welcome-systems">
          <div>
            <h2>Five ways to go deeper</h2>
            <p>With a beta account, you can bring a question to any of Alchymine’s five systems. Start where you need support.</p>
            <Link className="welcome-link" href="/pricing">What’s free and what’s planned</Link>
          </div>
          <div>{systems.map(([icon, name, question, description]) => (
            <details key={name}>
              <summary><SystemIcon icon={icon} className="w-6 h-6 shrink-0" /><span>{name}</span></summary>
              <p><strong>{question}</strong> {description}</p>
            </details>
          ))}</div>
        </section>
        <section className="welcome-section welcome-trust" id="ethics">
          <h2>First, do no harm</h2>
          <p>You choose what to write and what to keep. Guest reflections stay in this browser unless you save a file or copy them to your account. Saved account plans are encrypted at rest. We don’t send your purpose notes to AI.</p>
          <Link className="welcome-link" href="/privacy">Privacy and data choices</Link>
        </section>
        <Invitations />
      </main>
      <PublicFooter />
    </div>
  );
}
