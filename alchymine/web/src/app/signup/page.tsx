"use client";

import { FormEvent, Suspense, useState } from "react";
import { useEmailCredential } from "@/lib/useEmailCredential";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import Button from "@/components/shared/Button";
import { useAuth } from "@/lib/AuthContext";
import WaitlistForm from "@/components/public/WaitlistForm";
import { friendlyAuthError } from "@/lib/api";
import { MotionReveal } from "@/components/shared/MotionReveal";

export default function SignupPage() {
  return <Suspense><SignupForm /></Suspense>;
}

function SignupForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const fromPurpose = searchParams.get("from") === "purpose";
  const { register } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [promoCode = "", setPromoCode] = useEmailCredential("invite");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  function validate(): string | null {
    if (password.length < 8) return "Password must be at least 8 characters";
    if (password !== confirmPassword) return "Passwords do not match";
    if (!promoCode.trim()) return "Invitation code is required";
    return null;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");

    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }

    setLoading(true);
    try {
      await register(email, password, promoCode.trim());
      router.push(fromPurpose ? "/purpose" : "/dashboard");
    } catch (err) {
      setError(friendlyAuthError(err, "signup"));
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
            Create Account
          </h1>
          <hr className="rule-gold my-6 max-w-[120px] mx-auto" />
          <p className="text-text/80 mt-2 font-body">
            Create an account with your invitation. You can then save your plan across devices.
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
                autoComplete="new-password"
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full bg-white/[0.03] border border-white/40 rounded-xl px-4 py-3 text-base font-body placeholder:text-text/60 focus:border-primary focus:ring-1 focus:ring-primary focus:bg-white/[0.05] transition-all duration-300 focus:outline-none text-text"
                placeholder="Min 8 characters"
              />
            </div>

            <div>
              <label
                htmlFor="confirm-password"
                className="block font-body text-sm font-medium text-text/70 mb-1.5"
              >
                Confirm Password{" "}
                <span className="text-primary/60" aria-hidden="true">
                  *
                </span>
              </label>
              <input
                id="confirm-password"
                type="password"
                required
                aria-required="true"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full bg-white/[0.03] border border-white/40 rounded-xl px-4 py-3 text-base font-body placeholder:text-text/60 focus:border-primary focus:ring-1 focus:ring-primary focus:bg-white/[0.05] transition-all duration-300 focus:outline-none text-text"
                placeholder="Re-enter password"
              />
            </div>

            <div>
              <label
                htmlFor="promo-code"
                className="block font-body text-sm font-medium text-text/70 mb-1.5"
              >
                Invitation Code{" "}
                <span className="text-primary/60" aria-hidden="true">
                  *
                </span>
              </label>
              <input
                id="promo-code"
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                aria-required="true"
                value={promoCode}
                onChange={(e) => setPromoCode(e.target.value)}
                className="w-full bg-white/[0.03] border border-white/40 rounded-xl px-4 py-3 text-base font-body placeholder:text-text/60 focus:border-primary focus:ring-1 focus:ring-primary focus:bg-white/[0.05] transition-all duration-300 focus:outline-none text-text"
                placeholder="Enter your invitation code"
              />
            </div>

            <Button type="submit" loading={loading} className="w-full">
              Create Account
            </Button>

            <p className="text-center text-sm text-text/75">
              Already have an account?{" "}
              <Link
                href={fromPurpose ? "/login?from=purpose" : "/login"}
                className="text-primary hover:text-primary/80 transition-colors"
              >
                Sign in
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
