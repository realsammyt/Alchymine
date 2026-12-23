import Link from "next/link";
import PublicCount from "@/components/public/PublicCount";
import { publicMetadata } from "@/lib/publicSite";
import OfferInterest from "./OfferInterest";
import "./pricing.css";

export const metadata = publicMetadata("/pricing", "Pricing, free tools and beta access",
  "Start with the free purpose planner. Compare proposed Blueprint, Pro and Founding Member prices and request a beta invitation. No card needed.");

export default function PricingPage() {
  return (
    <div className="public-width prices">
      <PublicCount event="pricing_view" />
      <section className="free-offer">
        <div>
          <p className="public-kicker">Pricing and access</p>
          <h1>Start for free.</h1>
          <p className="public-lede">Build a purpose plan, try a small experiment and keep a copy. No invitation or payment needed.</p>
          <Link href="/purpose" className="welcome-button">Make my free plan</Link>
        </div>
        <div className="free-includes">
          <h2>Included today</h2>
          <ul>
            <li>A private planning exercise you can edit</li>
            <li>Check-ins and a review to decide what comes next</li>
            <li>A look across your experiments for what keeps coming back</li>
            <li>A plan you can print, download or open on another device</li>
            <li>Calendar reminders that leave your plan out</li>
            <li><Link className="public-link" href="/guides">Free field guides</Link></li>
          </ul>
        </div>
      </section>
      <section className="keep-options" aria-labelledby="keep-title">
        <h2 id="keep-title">Choose where your plan lives</h2>
        <p>All four are free. You can start with one and move to another.</p>
        <dl>
          <div>
            <dt>On paper</dt>
            <dd>Follow a <Link className="public-link" href="/guides">field guide</Link> with a pen, or print your plan with room to write on it.</dd>
          </div>
          <div>
            <dt>In this browser</dt>
            <dd>Come back to it on the same device. Anyone using this browser can open it, so skip this on a shared one.</dd>
          </div>
          <div>
            <dt>In a file you keep</dt>
            <dd>Save a copy and open it on any device, with no account. Changes don’t sync, so save a fresh copy when you move.</dd>
          </div>
          <div>
            <dt>In a beta account</dt>
            <dd>Sign in anywhere and pick up where you left off. You need <a className="public-link" href="#access">an invitation</a>. You can also get a summary from 20 assessment questions, with no birth details.</dd>
          </div>
        </dl>
      </section>
      <section id="plans" aria-labelledby="offers-title">
        <h2 id="offers-title">What we’re considering</h2>
        <p>These are proposed prices in US dollars. Paid plans aren’t on sale. Features and prices may change before launch.</p>
        <Link className="public-link" href="/blueprint-example">Read a fictional Blueprint example</Link>
        <OfferInterest />
      </section>
      <section className="access-questions" aria-labelledby="questions-title">
        <h2 id="questions-title">Questions about access</h2>
        <div>
          <details>
            <summary>What can I try before deciding?</summary>
            <p>Try the <Link className="public-link" href="/guides/career-change-experiment">career change exercise</Link> on your own, then compare your plan with <Link className="public-link" href="/blueprint-example">Sam’s worked example</Link>. Both are free. The proposed Blueprint would add a written report connecting your answers across five systems.</p>
          </details>
          <details>
            <summary>Do I need an invitation?</summary>
            <p>Only to create an account during the beta. You can use the free planner and field guides without signing in.</p>
          </details>
          <details>
            <summary>Why did I see a plan limit?</summary>
            <p>Certain features, including full reports and coaching, depend on your account’s access and allowance. If a reset date appeared, try again after that date. Your purpose plan stays available.</p>
          </details>
          <details>
            <summary>Does selecting a plan reserve a place?</summary>
            <p>No. You can tell us which offer you’re interested in when you request an invitation. There’s no purchase, trial or automatic renewal.</p>
          </details>
        </div>
      </section>
    </div>
  );
}
