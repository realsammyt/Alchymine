import Link from "next/link";
import { publicMetadata } from "@/lib/publicSite";
import AboutFeedback from "./AboutFeedback";

export const metadata = publicMetadata(
  "/about", "How the Alchymine purpose planner works",
  "Learn how a small experiment can help you decide what to do next, how Alchymine’s five systems fit together, and which features use AI.",
);

const systems = [
  ["Personalized Intelligence", "What comes easily to me?", "Consider patterns in your answers to personality questions. Numerology and astrology are optional symbolic prompts. Neither can tell you who you are or predict your future."],
  ["Ethical Healing", "What would support me today?", "Browse short practices and read their cautions, sources and evidence notes. You can skip any exercise or stop at any time. This library is for personal reflection and does not provide medical care."],
  ["Generational Wealth", "What can I make room for?", "Use a budget or a debt comparison to explore a choice. The calculators use fixed formulas and your inputs. Different assumptions can change the result."],
  ["Creative Development", "What do I want to make?", "Try a different medium or pick one constraint for a first draft. Your preferences can change, and you can revisit your answers."],
  ["Perspective Enhancement", "What else could be true?", "Look for an assumption in a decision. Try writing the strongest case for another view and see whether it changes your next step."],
];

const diagrams = [
  ["System architecture", "01-system-architecture"],
  ["Information flow", "02-information-flow"],
  ["User journey", "03-user-journey"],
  ["Feature overview", "04-current-functions"],
];

export default function AboutPage() {
  return (
    <article className="public-width privacy-page about-method">
      <header className="guide-heading">
        <p className="public-kicker">About Alchymine</p>
        <h1>How a small experiment can help you find a direction</h1>
        <p className="public-lede">You might have a clearer memory of a good ten minutes than an answer to “What’s my purpose?” The planner starts there.</p>
        <Link className="welcome-button" href="/purpose">Try the free planner</Link>
      </header>
      <section>
        <h2>Start with something that happened</h2>
        <p>Suppose you stayed after a meeting to walk a new colleague through a tricky task. You liked helping. Was it the teaching, the one-to-one conversation or solving the puzzle together?</p>
        <p>Pick one explanation to test. If you’re curious about teaching, make a three-step guide after lunch. Ask someone to use it. Later, write down which part you’d enjoy doing again.</p>
        <p>The planner suggests an action from your choices using fixed rules. You can change every suggestion, set a smaller backup step and choose when to review. On review day you can keep the idea, adjust it or let it go.</p>
        <p>One good week won’t tell you your purpose. After two reviews, you can look across your experiments to see what you returned to and what gave you energy. The page counts the choices in your saved plans, including any an example filled in, and quotes what you wrote. You decide what they add up to, write it as one sentence and plan the next step from there.</p>
        <Link className="public-link" href="/guides/career-change-experiment">Walk through the career example</Link>
      </section>
      <section id="five-systems">
        <h2>Five ways to explore a question</h2>
        <p>The invitation beta connects the planner to a wider set of tools. Start with the question that fits today.</p>
        {systems.map(([name, question, description]) => (
          <details key={name}>
            <summary>{name}</summary>
            <p><strong>{question}</strong> {description}</p>
          </details>
        ))}
      </section>
      <section id="ethics">
        <h2>What stays private</h2>
        <p>You can make a plan without telling us your name or creating an account. The planner works without AI. You choose whether to keep a browser copy, download your words or save a plan to an account.</p>
        <p>Some beta tools use AI, including chat and report narratives. A response can be wrong. Keep sensitive details out of chat. The server’s financial calculations run without sending your stored financial inputs to a language model. If you connect your own AI client, what you type there goes through that client.</p>
        <Link className="public-link" href="/privacy">Review data choices and public counts</Link>
      </section>
      <section id="architecture">
        <h2>Look inside the project</h2>
        <p>Read the <a href="https://github.com/realsammyt/Alchymine" rel="noreferrer">source code</a> to see how the tools work. The original design diagrams show the architecture and early plans. Some details have changed since they were drawn.</p>
        <ul>
          {diagrams.map(([label, file]) => (
            <li key={file}><a className="public-link" href={`/diagrams/${file}.png`}>{label} (PNG)</a></li>
          ))}
        </ul>
      </section>
      <section id="roadmap">
        <h2>What’s available now</h2>
        <p>The planner and <Link href="/guides">written guides</Link> are free. An invitation gives you a beta account. The paid plans on the <Link href="/pricing">pricing page</Link> are proposals. You can express interest without committing to a purchase.</p>
        <p>Was a step confusing or hard to use? Describe the step and leave personal reflections out of your message.</p>
        <AboutFeedback />
      </section>
    </article>
  );
}
