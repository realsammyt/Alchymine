/** Only the directory is needed on the home page. Guide text stays on the server. */
export const guides = [
  {
    slug: "finding-your-purpose", starter: "notice", minutes: 5,
    topic: "Finding direction",
    title: "How to find your purpose when nothing stands out",
    question: "What if I don’t know what I want?",
    description: "Use two ordinary moments from your day to spot a value worth exploring. Try a five-minute exercise, with a worked example and a question for later.",
  },
  {
    slug: "career-change-experiment", starter: "work", minutes: 15,
    topic: "Changing work",
    title: "Test a career change before making a commitment",
    question: "Would I enjoy different work?",
    description: "Try the smallest real task from a role you’re curious about. Compare what you expected with what you enjoyed before committing to a bigger change.",
  },
  {
    slug: "creative-practice", starter: "create", minutes: 5,
    topic: "Making time",
    title: "How to start a creative practice on a busy week",
    question: "How do I make time to create again?",
    description: "Build a creative habit around something already in your day. Choose a tiny project and a backup for the days when time gets away from you.",
  },
  {
    slug: "after-a-big-change", starter: "chapter", minutes: 15,
    topic: "A new chapter",
    title: "Find your footing after a big life change",
    question: "Who am I now that things have changed?",
    description: "When a job, a home or a role ends, work out which part of it you miss. Try one small way to have that part again, with a worked example.",
  },
  {
    slug: "too-many-interests", starter: "choose", minutes: 15,
    topic: "Choosing",
    title: "Choose between too many interests",
    question: "How do I choose when I want to do everything?",
    description: "Give two ideas the same fifteen minutes and notice which one you come back to. Includes a worked example and a safe place to keep the rest.",
  },
  {
    slug: "help-without-burning-out", starter: "help", minutes: 15,
    topic: "Giving back",
    title: "Find a way to help that you can keep doing",
    question: "How can I help without wearing myself out?",
    description: "Pick one need close to home, ask before you offer and decide where your part ends. Try it once, with a worked example.",
  },
] as const;
export type Guide = typeof guides[number];
