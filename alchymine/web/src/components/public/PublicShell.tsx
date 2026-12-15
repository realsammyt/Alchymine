import type { ReactNode } from "react";
import Link from "next/link";
import PublicHeader from "./PublicHeader";

export function PublicFooter() {
  return (
    <footer>
      <span>Alchymine</span>
      <nav aria-label="Footer">
        <Link href="/purpose">Purpose planner</Link>
        <Link href="/guides">Guides</Link>
        <Link href="/about">About</Link>
        <Link href="/pricing">Pricing</Link>
        <Link href="/privacy">Privacy</Link>
        <a href="https://github.com/realsammyt/Alchymine" rel="noreferrer">Source code</a>
      </nav>
      <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" rel="noreferrer">CC BY-NC-SA 4.0</a>
    </footer>
  );
}

export function PublicShell({ children }: { children: ReactNode }) {
  return (
    <div className="welcome public-site">
      <PublicHeader />
      <main id="main-content">{children}</main>
      <PublicFooter />
    </div>
  );
}
