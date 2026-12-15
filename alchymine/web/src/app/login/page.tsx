"use client";

import { FormEvent, Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import Button from "@/components/shared/Button";
import { useAuth } from "@/lib/AuthContext";
import WaitlistForm from "@/components/public/WaitlistForm";
import { friendlyAuthError } from "@/lib/api";
import { MotionReveal } from "@/components/shared/MotionReveal";

export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>;
}

function LoginForm() {
  const router = useRouter();
  const fromPurpose = useSearchParams().get("from") === "purpose";
  const { login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      await login(email, password);
      router.push(fromPurpose ? "/purpose" : "/dashboard");
    } catch (err) {
      setError(friendlyAuthError(err, "login"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <main id="main-content" className="grain-overlay min-h-screen flex items-center justify-center px-4 py-8 sm:py-4">
      <div className="bg-atmosphere w-full max-w-md">
        <div className="text-center mb-8">
          <Link
            href="/"
            className="inline-block font-display text-2xl font-light tracking-wide text-gradient-gold mb-6 hover:opacity-80 transition-opacity"
            aria-label="Alchymine home"
          >
            Alchymine
          </Link>
          <h1 className="font-display text-display-md font-light text-gradient-gold">
            Welcome Back
          </h1>
          <hr className="rule-gold my-6 max-w-[120px] mx-auto" />
          <p className="text-text/80 mt-2 font-body">
            Sign in to your Alchymine account
          </p>
        </div>

        <MotionReveal delay={0.1}>
          <form onSubmit={handleSubmit} className="card-surface p-6 space-y-5">
            {error && (
              <div
                role="alert"
                aria-live="assertive"
                className="bg-primary-dark/10 border border-primary-dark/20 text-primary text-sm font-body rounded-xl p-3"
              >
                {error}
              </div>
            )}

            <div>
              <label
                htmlFor="email"
                className="block font-body text-sm font-medium text-text/70 mb-1.5"
              >
                Email{" "}
                <span className="text-primary/60" aria-hidden="true">
                  *
                </span>
              </label>
              <input
                id="email"
                type="email"
                required
                aria-required="true"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full bg-white/[0.03] border border-white/40 rounded-xl px-4 py-3 text-base font-body placeholder:text-text/60 focus:border-primary focus:ring-1 focus:ring-primary focus:bg-white/[0.05] transition-all duration-300 focus:outline-none text-text"
                placeholder="you@example.com"
              />
            </div>

            <div>
              <label
                htmlFor="password"
                className="block font-body text-sm font-medium text-text/70 mb-1.5"
              >
                Password{" "}
                <span className="text-primary/60" aria-hidden="true">
                  *
                </span>
              </label>
              <input
                id="password"
                type="password"
                required
                aria-required="true"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full bg-white/[0.03] border border-white/40 rounded-xl px-4 py-3 text-base font-body placeholder:text-text/60 focus:border-primary focus:ring-1 focus:ring-primary focus:bg-white/[0.05] transition-all duration-300 focus:outline-none text-text"
                placeholder="Your password"
              />
            </div>

            <div className="flex items-center justify-between">
              <Link
                href="/forgot-password"
                className="text-sm text-text/75 hover:text-text/70 transition-colors"
              >
                Forgot password?
              </Link>
            </div>

            <Button type="submit" loading={loading} className="w-full">
              Sign In
            </Button>

            <p className="text-center text-sm text-text/75">
              Don&apos;t have an account?{" "}
              <Link
                href={fromPurpose ? "/signup?from=purpose" : "/signup"}
                className="text-primary hover:text-primary/80 transition-colors"
              >
                Sign up
              </Link>
            </p>
          </form>
        </MotionReveal>

        <MotionReveal delay={0.2}>
          <section className="mt-6 card-surface p-6" aria-labelledby="waitlist-title">
            <h2 id="waitlist-title" className="font-display text-2xl text-text">
              Need an invitation?
            </h2>
            <p className="font-body text-base text-text/80 mt-2">
              You can <Link href="/purpose" className="text-primary underline underline-offset-4">make a free plan</Link> without an account or ask to join the beta.
            </p>
            <WaitlistForm label="Join the Waitlist" buttonLabel="Join Waitlist" />
          </section>
        </MotionReveal>
      </div>
    </main>
  );
}
