"use client";

import Link from "next/link";
import { useState } from "react";
import WaitlistForm from "@/components/public/WaitlistForm";
import { useAuth } from "@/lib/AuthContext";
import type { WaitlistInterest } from "@/lib/api";

const offers = [
  {
    id: "blueprint",
    name: "Blueprint",
    price: "$33",
    term: "one time",
    description:
      "A personal report connecting the five systems, with a PDF you can revisit on your own.",
  },
  {
    id: "pro",
    name: "Alchymine Pro",
    price: "$11",
    term: "per month or $111 a year",
    description:
      "Ongoing coaching and guided practice for people who want to revisit their progress over time.",
  },
  {
    id: "founding",
    name: "Founding Member",
    price: "$222",
    term: "one time",
    description:
      "A proposed lifetime option for early supporters. Usage limits and long-term terms are still under review.",
  },
] as const;

export default function OfferInterest() {
  const { user, isLoading } = useAuth();
  const [choice, setChoice] = useState<WaitlistInterest>("beta");
  const [sent, setSent] = useState(false);
  const [pending, setPending] = useState(false);
  const selectable = !user && !isLoading && !sent;
  const Card = selectable ? "label" : "div";
  const selected = offers.find((offer) => offer.id === choice);

  return (
    <>
      <fieldset disabled={!selectable || pending}>
        <legend className={selectable ? "choose-intro" : "sr-only"}>
          Which would interest you most? (optional)
        </legend>
        <div className="offer-list">
          {offers.map((offer) => (
            <Card key={offer.id} className="offer-option">
              <span className="offer-option-name">{offer.name}</span>
              <span id={offer.id + "-price"} className="offer-price">
                {offer.price}
              </span>
              <span id={offer.id + "-term"} className="offer-term">
                {offer.term}
              </span>
              <span id={offer.id + "-description"} className="offer-description">
                {offer.description}
              </span>
              {selectable && (
                <span className="offer-select">
                  <input
                    type="radio"
                    name="interest"
                    value={offer.id}
                    aria-label={offer.name}
                    aria-describedby={
                      offer.id + "-price " + offer.id + "-term " + offer.id + "-description"
                    }
                    checked={choice === offer.id}
                    onChange={() => setChoice(offer.id)}
                  />
                  I’m interested
                </span>
              )}
            </Card>
          ))}
        </div>
        {selectable && (
          <label className="no-offer">
            <input
              type="radio"
              name="interest"
              value="beta"
              checked={choice === "beta"}
              onChange={() => setChoice("beta")}
            />
            Just the beta invitation
          </label>
        )}
      </fieldset>
      <div className="offer-invite" id="access">
        {isLoading ? (
          <p role="status">Checking whether you already have access…</p>
        ) : user ? (
          <>
            <h2>You have an account</h2>
            <div>
              <p>
                Your invitation gives you an account. Full reports and coaching have separate access
                limits, and there’s no checkout yet. You can keep working on your purpose plan for
                free.
              </p>
              <Link className="public-link" href="/purpose">
                Open my plan
              </Link>
              {" · "}
              <Link className="public-link" href="/dashboard" prefetch={false}>
                Go to my dashboard
              </Link>
            </div>
          </>
        ) : (
          <>
            <div>
              <h2>Request beta access</h2>
              <p>
                Have a code?{" "}
                <Link className="public-link" href="/signup" prefetch={false}>
                  Use your invitation
                </Link>
              </p>
            </div>
            <div>
              {!sent && (
                <p>
                  {selected
                    ? "Invitation with interest in " + selected.name + "."
                    : "Get an invitation when there’s room in the beta."}
                </p>
              )}
              <WaitlistForm
                buttonLabel="Request invitation"
                interest={choice}
                onJoined={() => setSent(true)}
                onPending={setPending}
              />
            </div>
          </>
        )}
      </div>
    </>
  );
}
