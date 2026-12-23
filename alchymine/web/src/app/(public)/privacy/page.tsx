import Link from "next/link";
import { publicMetadata } from "@/lib/publicSite";
import CountChoice from "./CountChoice";
import PrivacyRequest from "./PrivacyRequest";

export const metadata = publicMetadata(
  "/privacy", "Privacy and data choices",
  "Learn where your purpose plan lives, control public activity counts and ask to remove your email from the invitation list.",
);

export default function PrivacyPage() {
  return (
    <article className="public-width privacy-page">
      <header className="guide-heading">
        <p className="public-kicker">Your information</p>
        <h1>Privacy and choices</h1>
        <p className="public-lede">You can make a plan without an account or an email address. Here’s what changes when you decide to keep it.</p>
      </header>
      <section>
        <h2>Where your plan lives</h2>
        <p>As a guest, your words stay on the page unless you choose to save or download them. A browser copy stays on that device until you clear it or the browser removes it. Anyone using that browser profile can open it, even after sign-out. Avoid this option on a shared device.</p>
        <p>When you sign in, new plans and check-ins are saved to your account and encrypted in the database. Copying a guest plan to an empty account takes a separate confirmation. You can then remove the separate browser copy. The planner doesn’t send your writing to an AI service.</p>
        <p>Open <Link href="/purpose">your path</Link> to download your history or choose “Clear my path”. Choose “Clear browser copy” separately to remove a guest copy. On a shared device you can start a separate plan without opening or changing the existing one. The text download and the copy you can reopen both include your notes. Neither is encrypted. When you open a saved copy, the page reads it on your device. It isn’t uploaded unless you choose to copy it to your account. Calendar files use a general prompt with a date or time. Files and events you’ve saved elsewhere are yours to remove.</p>
      </section>
      <section>
        <h2>Assessment answers and reports</h2>
        <p>Members can answer 20 questions without a name or birth details. When you ask for a free summary, the server scores your answers using fixed rules. Viewing it doesn’t store those answers or send them to an AI provider. If you bring an idea into the planner, this tab carries just the chosen exercise. We don’t put scores or answers in the link.</p>
        <p>With a saved profile, you can choose to save your answers and reopen them from the dashboard. A full report stores a copy of what you submit and may use AI to write parts of the report. New saved answers and report contents are encrypted in the database. Older records and backups may still contain earlier, unencrypted copies.</p>
        <p>Summary downloads can include personal traits and your answers about comfort with financial risk. Keep them somewhere private. Leaving the page clears answers you haven’t saved.</p>
      </section>
      <section id="invitations">
        <h2>Invitation requests</h2>
        <p>We keep the email you provide, the date, your original plan interest if you chose one, and your invitation status. Administrators use this list to manage beta access and see which plans interest people. Entering the same email again keeps the first choice.</p>
        <p>Joining requests a beta invitation. It doesn’t start a subscription, sign you up for marketing emails or attach a guest plan. You can <a href="#request">request removal below</a>.</p>
      </section>
      <section id="counts">
        <h2>Public activity counts</h2>
        <p>We count guest views of the home page, individual guides and pricing, starts and first plans in the guest planner, guest text downloads, successful shares or link copies, and invitation form submissions. We also count new accounts and how many currently have a saved path.</p>
        <p>The public counter sends the kind of action and a broad source such as search or a referral. It doesn’t send your email, writing, full address of the page, sign-in cookie or a visitor ID. We add those counts together by day. They can’t tell us who moved from one step to the next.</p>
        <p>Turn off future public counts here. We remember that choice in this browser’s site storage. Clearing site data resets it. We also skip these counts when Do Not Track or Global Privacy Control is on, or when we can’t read that storage.</p>
        <CountChoice />
      </section>
      <section>
        <h2>Using other features</h2>
        <p>Sign-in uses cookies. Other features can store birth details, profile answers, practice activity, financial inputs, chat messages and journal entries. If you use coaching, generated reports or artwork, the service can send relevant inputs to the configured AI provider. Keep details you don’t want processed out of those features.</p>
        <p>Hosting and security systems can process network details such as your IP address, request time and the URL you open. Email delivery providers process messages like invitations and password resets. Avoid putting personal information in links.</p>
      </section>
      <section id="request">
        <h2>Make a privacy request</h2>
        <p>Use the email you joined with. You don’t need to sign in. An administrator reviews each request before changing any records.</p>
        <PrivacyRequest />
      </section>
    </article>
  );
}
