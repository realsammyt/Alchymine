import { dayKeyMinus, localDayKey } from "./localDay";
import type { PurposeExperiment } from "./purpose";

export const values = [
  { name: "Belonging", hint: "Help someone feel included", signal: "Was there a moment when I felt more connected, or less alone?" },
  { name: "Curiosity", hint: "Follow a question", signal: "What did I learn that made me want to ask another question?" },
  { name: "Care", hint: "Make a hard day easier", signal: "What felt a little easier afterwards, and for whom?" },
  { name: "Creativity", hint: "Give an idea a form", signal: "Which part did I want to keep working on after I stopped?" },
  { name: "Fairness", hint: "Make a barrier smaller", signal: "Who had an easier time taking part? Who was still left out?" },
  { name: "Freedom", hint: "Make room for a choice", signal: "What choice became possible that wasn’t there before?" },
];

export const audiences = [
  "myself",
  "my family",
  "a friend",
  "people at work",
  "my community",
  "someone just starting out",
];

export const cues = [
  "After my first drink of the day",
  "When I finish lunch",
  "Before I put my phone away for the night",
];

// These are writing prompts. Nothing is inferred from someone's personal
// story. Each activity has a smaller form that still tests the same idea.
const starters = [
  {
    name: "Listening",
    verb: "listening closely",
    action: [
      "Ask someone who wants to talk, “What’s been on your mind?” Listen without trying to fix it.",
      "Invite someone to talk about a decision. Listen, then ask if you’ve understood what matters most.",
      "Ask a willing partner to take turns listening. Give each person ten minutes, then compare what surprised you.",
    ],
    fallback: "Write one question I’d genuinely like to hear the answer to.",
    solo: [
      "Record a private voice note about something I keep putting off. Listen for what I want.",
      "Write about a moment I felt like myself. Read it back and underline the part I want more of.",
      "Take a quiet break without a screen. Record what keeps coming to mind and one thing it might be asking of me.",
    ],
    smallSolo: "Finish the sentence “I keep wishing I could…”",
  },
  {
    name: "Making things",
    verb: "making things",
    action: [
      "Sketch a rough version of something I wish existed. A few lines are enough.",
      "Make a tiny first version of an idea using only what’s already within reach.",
      "Make one usable example, try it out and mark the first thing I’d change.",
    ],
    fallback: "Draw the first line or write the opening sentence.",
  },
  {
    name: "Explaining",
    verb: "making things easier to understand",
    action: [
      "Write the tip I wish someone had given me when I was starting out.",
      "Explain one confusing task in three steps. Try following only those instructions.",
      "Make a one-page guide for a beginner. Work through it once and replace the first unclear step with an example.",
    ],
    fallback: "Name the first confusing part in plain words.",
  },
  {
    name: "Organizing",
    verb: "bringing order to messy situations",
    action: [
      "Find one recurring hassle and remove a single step from it.",
      "Make a short checklist for a recurring hassle. Try the first step now.",
      "Walk through a task that keeps getting delayed. Rearrange one part to make it easier to begin, then test it.",
    ],
    fallback: "Put one thing I’ll need where I can see it.",
  },
  {
    name: "Connecting people",
    verb: "bringing people together",
    action: [
      "Send a low-pressure invitation to someone I’d like to spend time with.",
      "Invite someone to a short conversation about an interest we share. Give them an easy way to decline.",
      "Plan a small gathering around a shared interest. Ask one person what would make it easy to join.",
    ],
    fallback: "Write down one person and one thing we could do together.",
  },
  {
    name: "Noticing patterns",
    verb: "noticing what others might miss",
    action: [
      "Recall two times this week I lost track of time. Write down what they had in common.",
      "Trace one routine from start to finish. Mark the moment my energy changed and what happened just before.",
      "Compare two days that felt different. Pick one difference and change a small part of tomorrow’s routine to test it.",
    ],
    fallback: "Name one moment I’d willingly repeat.",
  },
];

export const strengths = starters.map(({ name }) => name);
type Clues = Pick<PurposeExperiment, "value" | "strength" | "audience" | "minutes">;

export function ideasFor({ value, strength, audience, minutes }: Clues) {
  const theme = values.find((item) => item.name === value);
  const starter = starters.find((item) => item.name === strength);
  const solo = audience === "myself";
  const size = minutes === 5 ? 0 : minutes === 15 ? 1 : 2;
  if (solo && strength === "Noticing patterns" && value === "Curiosity") {
    return {
      direction: "I want to find out what draws me in before I choose a direction.",
      action: [
        "Think back over today. Write down one moment I wanted to last longer and one I was glad to finish.",
        "Look back at three ordinary days. Circle the moments I’d willingly repeat. What was I doing, and who was there?",
        "Pick a moment I enjoyed this week. Repeat one part of it for a few minutes, then write down what felt different.",
      ][size],
      fallback: "Finish the sentence “I lost track of time when…”",
      signal: "What was I drawn to? Is there a small way to try it again?",
    };
  }
  const action = (solo && starter?.solo ? starter.solo : starter?.action)?.[size];
  const verb = starter?.verb ?? "using my strength in " + strength;
  const focus = theme ? theme.name.toLowerCase() : value;
  const intention: Record<string, string> = {
    Belonging: "feel included",
    Curiosity: "follow a question worth asking",
    Care: "get through a hard day a little more easily",
    Creativity: "give an idea a form",
    Fairness: "have a fair chance to take part",
    Freedom: "have more say in everyday choices",
  };
  return {
    direction: theme
      ? "I want to help " + audience + " " + intention[theme.name] + " by " + verb + "."
      : "I want to offer " + audience + " more " + focus + " by " + verb + ".",
    action: action ?? [
      "Write one example of how I could use " + strength + " for " + audience + ". Try the first step.",
      "Use " + strength + " to make one everyday task easier for " + audience + ".",
      "Choose one real need, try using " + strength + " to meet it and record what changed for " + audience + ".",
    ][size],
    fallback: (solo && starter?.smallSolo) || starter?.fallback || "Write the first step I could take in two minutes.",
    signal: theme?.signal ?? "What changed, if anything, for " + audience + "?",
  };
}

export function newExperiment(day: string): PurposeExperiment {
  return {
    value: "", strength: "", audience: "", moment: "", direction: "",
    minutes: 5, action: "", cue: "", fallback: "", signal: "",
    start_day: day, review_day: localDayKey(dayKeyMinus(day, -7)),
    checkins: [], review: null,
  };
}

/** A starting point for someone who can't name a value or strength yet. */
export function noticingExperiment(day: string, moment = ""): PurposeExperiment {
  const draft = reviseClues(newExperiment(day), {
    value: "Curiosity", strength: "Noticing patterns", audience: "myself",
  });
  return { ...draft, cue: "Before I put my phone away for the night", moment };
}

/** These are public examples. Keep all personal answers out of links. */
export function guideExperiment(day: string, hash: string): PurposeExperiment | null {
  switch (hash) {
    case "#try-notice": return noticingExperiment(day);
    case "#try-work": return {
      ...newExperiment(day), value: "Curiosity", strength: "Explaining", audience: "someone just starting out",
      minutes: 15, direction: "I want to find out whether I enjoy teaching someone a new skill.",
      action: "Make a three-step guide to a task I know well. Try following only what I wrote.",
      cue: "After lunch on my next workday", fallback: "Write the first instruction in plain words.",
      signal: "Which part, if any, would I enjoy doing again?",
    };
    case "#try-create": return {
      ...newExperiment(day), value: "Creativity", strength: "Making things", audience: "myself",
      direction: "I want to make drawing part of my ordinary day again.",
      action: "Draw one object on the table for five minutes.", cue: "After breakfast",
      fallback: "Draw just the outline.", signal: "What did I notice that I usually rush past?",
    };
    default: return null;
  }
}

/** Keep a person's edits when they revisit earlier questions. */
export function reviseClues(
  current: PurposeExperiment,
  patch: Partial<Clues>,
): PurposeExperiment {
  const before = ideasFor(current);
  const next = { ...current, ...patch };
  const after = ideasFor(next);
  for (const key of ["direction", "action", "fallback", "signal"] as const) {
    if (current[key] === before[key] || !current[key].trim()) next[key] = after[key];
  }
  return next;
}
