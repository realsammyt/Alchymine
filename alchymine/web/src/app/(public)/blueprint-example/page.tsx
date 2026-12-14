import Link from "next/link";
import { publicMetadata, siteOrigin } from "@/lib/publicSite";
import "./blueprint-example.css";

export const metadata = publicMetadata(
  "/blueprint-example",
  "Could teaching suit me? A sample Blueprint",
  "Sam likes explaining things and finds groups tiring. Read a fictional Blueprint and try a free teaching experiment before committing to a course.",
);

const readings = [
  {
    system: "Personalized Intelligence",
    question: "What comes easily to me?",
    text: "Sam likes a good puzzle, puts ideas in a careful order and finds long stretches in a crowd tiring. Does that sound familiar to Sam? Keep only the parts that fit.",
  },
  {
    system: "Ethical Healing",
    question: "What would support me today?",
    text: "Sam wanted an hour alone after the last workshop. Leave that hour open after the next one and see whether the prospect of teaching feels different.",
  },
  {
    system: "Generational Wealth",
    question: "What can I make room for?",
    text: "Sam has Saturday morning free and an old sweater with a hole in the elbow. What could Sam learn with those two things before committing money or working hours to a course?",
  },
  {
    system: "Creative Development",
    question: "What do I want to make?",
    text: "Give the first draft one constraint. It has to fit on a single page, sketch included. A page is small enough to finish in a morning and specific enough for someone else to follow.",
  },
  {
    system: "Perspective Enhancement",
    question: "What else could be true?",
    text: "Sam has been picturing a classroom. What if the part Sam loves is making a puzzle easier for one person? A written guide and a kitchen table lesson would test that possibility.",
  },
];

const plan = [
  ["When", "Saturday morning after breakfast, about twenty minutes."],
  ["Try", "Write one page that teaches Jo, a friend, how to darn a small hole in a sweater."],
  ["Smaller version", "Write only the first step."],
  ["Then", "Send the page to Jo and ask which step was confusing."],
  ["Notice", "How the writing felt, and how answering Jo’s question felt."],
  ["Review", "The following Saturday. Repeat it, change one thing or let it go."],
];

const notes = [
  [
    "Saturday",
    "Took twice as long as I planned. Redrew the weaving sketch twice and didn’t notice the time go.",
  ],
  [
    "Sunday",
    "Jo asked whether step two goes over the hole or around it. I thought that was obvious. It wasn’t. Rewriting it was the best part of the weekend.",
  ],
  [
    "Wednesday",
    "Jo darned a sock with my page and sent a photo. I felt proud. I also noticed I didn’t need any quiet time afterward.",
  ],
  [
    "Friday",
    "Pictured teaching this to twelve people at the library and wanted to cancel already. Pictured two friends at my kitchen table and wanted to start.",
  ],
];

export default function BlueprintExamplePage() {
  return (
    <article className="public-width bp">
      <header className="bp-intro">
        <p className="public-kicker">Alchymine · Sample Blueprint excerpt</p>
        <h1>What would a Blueprint add?</h1>
        <p className="public-lede">
          The free planner helps you test one idea at a time. A Blueprint, as we’re proposing it,
          would read your answers from all five systems side by side and look for the place where
          they disagree. That’s often the most useful thing to test next.
        </p>
        <p className="bp-notice" role="note">
          <strong>Sam is fictional.</strong> This is an editorial illustration we wrote to show the
          format. It isn’t output from Alchymine, a customer’s story or an offer for sale.
          Blueprints can’t be bought yet, and what one includes may change before launch.
        </p>
      </header>

      <section className="bp-compare" aria-labelledby="bp-compare-title">
        <h2 id="bp-compare-title" className="sr-only">
          Free plan compared with a proposed Blueprint
        </h2>
        <div>
          <h3>Free today</h3>
          <ul>
            <li>One experiment you design and can change</li>
            <li>Check-ins and a review on the day you pick</li>
            <li>A text download and a calendar reminder</li>
          </ul>
        </div>
        <div>
          <h3>
            A Blueprint would add <span>(proposed, $33 once)</span>
          </h3>
          <ul>
            <li>One written report that reads your answers from all five systems together</li>
            <li>A plain note on where those answers agree and where they pull apart</li>
            <li>A next experiment shaped around that tension</li>
            <li>A PDF you can keep and print</li>
          </ul>
          <p className="public-small">
            In the beta, a report can include AI-written sections. They can be wrong. Decisions stay
            with you.
          </p>
        </div>
      </section>

      <section className="bp-sheet" aria-labelledby="bp-sheet-title">
        <div className="bp-band">
          <span>Blueprint excerpt</span>
          <span>Fictional sample for Sam</span>
        </div>
        <h2 id="bp-sheet-title">Could teaching suit me?</h2>
        <p className="bp-byline">Sam’s question, in Sam’s words</p>

        <h3>Where Sam is starting</h3>
        <p>
          Sam is the person friends call when a form makes no sense. Sam enjoys explaining things
          and has started to wonder about teaching. Something else showed up after last month’s team
          workshop. It went well, and Sam still wanted an hour alone afterward with the door shut.
        </p>

        <h3>Five readings of one question</h3>
        <ol className="bp-readings">
          {readings.map(({ system, question, text }) => (
            <li key={system}>
              <div>
                <h4>{system}</h4>
                <p className="bp-question">{question}</p>
              </div>
              <p>{text}</p>
            </li>
          ))}
        </ol>

        <h3>Where the readings pull apart</h3>
        <p className="bp-tension">
          Two things seem true for Sam at once. Making a hard idea clear gives Sam energy. Being in
          a group takes some away. A course plan built on the first could quietly ignore the second.
          So the question worth testing is smaller than “Should I teach?” It’s “Which kind of
          explaining leaves me wanting to do it again?”
        </p>

        <h3>A small experiment</h3>
        <dl className="bp-plan">
          {plan.map(([term, detail]) => (
            <div key={term}>
              <dt>{term}</dt>
              <dd>{detail}</dd>
            </div>
          ))}
        </dl>

        <figure className="bp-draft">
          <ol>
            <li>
              Turn the sweater inside out. Sew a loose ring of small stitches around the hole, a
              little way into the sound knit.
            </li>
            <li>
              Lay yarn back and forth across the hole in one direction, catching the ring on each
              side.
            </li>
            <li>
              Weave across those strands the other way, over one and under one, until the gap is
              filled.
            </li>
          </ol>
          <svg
            viewBox="0 0 120 120"
            role="img"
            aria-label="Sam’s sketch of yarn woven over and under across a hole"
          >
            <circle
              cx="60"
              cy="60"
              r="44"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeDasharray="4 4"
            />
            {[36, 48, 60, 72, 84].map((x) => (
              <line key={x} x1={x} y1="22" x2={x} y2="98" stroke="currentColor" strokeWidth="1.5" />
            ))}
            {[40, 52, 64, 76].map((y, row) => (
              <path
                key={y}
                d={`M24 ${y} ${[36, 48, 60, 72, 84, 96].map((x, i) => `Q${x - 6} ${y + ((i + row) % 2 ? 5 : -5)} ${x} ${y}`).join(" ")}`}
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              />
            ))}
          </svg>
          <figcaption>
            Sam’s first draft, as Jo received it. Step two was the confusing one.
          </figcaption>
        </figure>

        <h3>Sam’s notes from the week</h3>
        <ul className="bp-notes">
          {notes.map(([day, note]) => (
            <li key={day}>
              <span>{day}</span>
              <p>{note}</p>
            </li>
          ))}
        </ul>

        <div className="bp-decision">
          <h3>Sam’s decision</h3>
          <p>
            Repeat, with one change. Sam will keep the subject and change the room. Next Saturday
            Sam will teach two friends at the kitchen table for half an hour, then keep an hour free
            afterward. Then Sam can compare the two experiences and decide which to repeat.
          </p>
        </div>

        <div className="bp-on-paper">
          <h3>What could you try for fifteen minutes?</h3>
          <div aria-hidden="true" />
          <p>
            Make your own plan for free at{" "}
            <a href={siteOrigin + "/purpose"}>{new URL(siteOrigin).host}/purpose</a>
          </p>
        </div>
        <p className="bp-fine">
          Sam and Jo are invented. This sample was written for reflection. A Blueprint can’t predict
          the outcome of a choice or replace professional advice.
        </p>
      </section>

      <section className="bp-next" aria-labelledby="bp-next-title">
        <h2 id="bp-next-title">Try Sam’s experiment with your own idea</h2>
        <p>
          The free planner starts with the same teaching example. You can change every part of it
          and you don’t need an account.
        </p>
        <div>
          <Link className="welcome-button" href="/purpose#try-work">
            Try the teaching experiment
          </Link>
          <Link className="public-link" href="/pricing#plans">
            Compare proposed plans
          </Link>
        </div>
      </section>
    </article>
  );
}
