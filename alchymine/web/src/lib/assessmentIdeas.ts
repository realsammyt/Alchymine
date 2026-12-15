import type { BigFiveScores } from "./api";
import { newExperiment, reviseClues } from "./purposeIdeas";

// These suggestions are editable examples. Only the chosen example can
// travel to the planner. Never pass a score or an answer to that page.
const ideas = {
  notice: {
    value: "Curiosity",
    strength: "Noticing patterns",
    audience: "myself",
    action:
      "Look back over yesterday. Pick one moment I’d like to repeat and set aside five minutes for it this week.",
    fallback: "Name one moment I’d like to repeat.",
    signal: "What did I enjoy enough to do again?",
  },
  listen: {
    value: "Care",
    strength: "Listening",
    audience: "myself",
    action: "After a busy moment, write down one thing I want to make easier tomorrow.",
    fallback: "Name the part that was hardest.",
    signal: "What helped, even a little?",
  },
  explain: {
    value: "Creativity",
    strength: "Explaining",
    audience: "someone just starting out",
    action: "Try two ways to explain one idea I care about, perhaps a sketch and a paragraph.",
    fallback: "Write the first sentence.",
    signal: "Which way would I like to try again?",
  },
  help: {
    value: "Care",
    strength: "Listening",
    audience: "a friend",
    action:
      "Ask a friend what would make one small task easier. Listen first, then offer one thing I can do.",
    fallback: "Think of a question that leaves room for a no.",
    signal: "What did my friend actually ask for?",
  },
  organize: {
    value: "Freedom",
    strength: "Organizing",
    audience: "myself",
    action: "Turn an unfinished project into a short checklist. Try the first step.",
    fallback: "Write down the first thing I need.",
    signal: "What made it easier to start?",
  },
  connect: {
    value: "Belonging",
    strength: "Connecting people",
    audience: "a friend",
    action: "Invite a friend to try one part of a project together. Give them room to decline.",
    fallback: "Write a one-sentence invitation.",
    signal: "Which part gave me energy?",
  },
} as const;

export type Idea = keyof typeof ideas;
const choices = Object.keys(ideas) as Idea[];

export function firstIdea(scores: BigFiveScores): Idea {
  if (scores.neuroticism >= 60) return "listen";
  if (scores.openness >= 60) return "explain";
  if (scores.agreeableness >= 60) return "help";
  if (scores.conscientiousness >= 60) return "organize";
  if (scores.extraversion >= 60) return "connect";
  return "notice";
}

export function nextIdea(current: Idea): Idea {
  return choices[(choices.indexOf(current) + 1) % choices.length];
}

export function ideaText(idea: Idea) {
  return ideas[idea].action;
}

export function draftFromIdea(day: string, idea: Idea) {
  const { value, strength, audience, ...details } = ideas[idea];
  const draft = reviseClues(newExperiment(day), { value, strength, audience });
  return { ...draft, ...details, cue: "When I finish lunch" };
}

// Link.onNavigate runs only on a same-window client transition. Expire the
// choice if navigation fails, and consume it once, even for an account switch.
// No browser storage, route parameters, analytics or cross-tab messages.
let pending: { owner: string; idea: Idea; expires: number } | undefined;

export function bringIdea(owner: string, idea: Idea) {
  if (typeof window === "undefined") return;
  const ticket = { owner, idea, expires: Date.now() + 60_000 };
  pending = ticket;
  window.setTimeout(() => {
    if (pending === ticket) pending = undefined;
  }, 60_000);
}

export function takeIdea(owner: string | null): Idea | undefined {
  const ticket = pending;
  pending = undefined;
  if (ticket && ticket.owner === owner && ticket.expires > Date.now()) return ticket.idea;
}
