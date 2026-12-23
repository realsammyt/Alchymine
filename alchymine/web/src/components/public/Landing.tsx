import Link from "next/link";
import WaitlistForm from "./WaitlistForm";
import { PublicFooter } from "./PublicShell";
import { guides } from "@/lib/guides";
import PublicHeader from "./PublicHeader";
import { SystemIcon } from "@/components/shared/Icons";
import { HeroPurposeLink, LandingExample, LandingGate } from "./LandingInteractive";

const systems = [
  ["brain", "Personalized Intelligence", "What comes naturally to me?", "Explore personality traits and strengths. Use numerology and astrology as optional prompts for reflection."],
  ["leaf", "Ethical Healing", "What would help me feel supported?", "Choose a practice by the time you have. Read the evidence and cautions before deciding whether to try it."],
  ["chart", "Generational Wealth", "What can I make room for?", "Work through a budget or compare debt payoff plans using calculations you can inspect."],
  ["palette", "Creative Development", "What do I want to make?", "Try a different medium, make a first draft or plan the next step of a project."],
  ["telescope", "Perspective Enhancement", "What else might be true?", "Look at a decision from another angle and test an assumption you’ve been carrying."],
];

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
  return (
    <LandingGate>
      <PublicHeader landing />
      <main id="main-content">
        <section className="welcome-hero">
          <div className="welcome-art" aria-hidden="true" />
          <div className="welcome-copy">
            <h1>Find a direction that feels like yours.</h1>
            <p>A sense of purpose can start with one ordinary moment. Turn yours into a small experiment to try this week.</p>
            <HeroPurposeLink />
          </div>
        </section>
        <LandingExample />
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
    </LandingGate>
  );
}
