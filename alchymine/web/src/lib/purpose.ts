/** A path is a sequence of experiments. Only the latest can be open. */
export interface PurposePath {
  experiments: PurposeExperiment[];
}

export interface PurposeCheckin {
  day: string;
  outcome: "tried" | "smaller" | "blocked";
  energy: "more" | "same" | "less" | null;
  note: string;
}

export interface PurposeReview {
  day: string;
  decision: "keep" | "adjust" | "release";
  learning: string;
}

export interface PurposeExperiment {
  value: string;
  strength: string;
  audience: string;
  moment: string;
  direction: string;
  action: string;
  cue: string;
  fallback: string;
  signal: string;
  minutes: 5 | 15 | 30;
  start_day: string;
  review_day: string;
  checkins: PurposeCheckin[];
  review: PurposeReview | null;
}

export interface PurposeSnapshot {
  user_id: string;
  revision: string | null;
  path: PurposePath | null;
}

export interface PurposeSummary {
  user_id: string;
  current: {
    direction: string;
    action: string;
    cue: string;
    review_day: string;
    last_checkin_day: string | null;
    decision: PurposeReview["decision"] | null;
  } | null;
}
