import type { Guide } from "@/lib/guides";

type Exercise = {
  opening: string;
  steps: { title: string; body: string }[];
  example: { title: string; body: string };
  review: string;
};

export const exercises: Record<Guide["starter"], Exercise> = {
  notice: {
    opening: "“What should I do with my life?” asks you to see years ahead. You might have a better answer to a smaller question. Which five minutes of yesterday would you like to have back?",
    steps: [
      {
        title: "Put two moments side by side",
        body: "Draw a line down a page. On the left, write a moment you wanted to last longer. On the right, a moment you were glad to finish. A bus ride, a conversation or a few minutes alone all count. If yesterday was difficult, try another day or use two moments you can imagine.",
      },
      {
        title: "Find the part that mattered",
        body: "Underline the verb in each memory. Were you making something, keeping someone company or deciding how to spend your time? Change one detail in your mind. Would sorting books have felt as good on your own? If the answer is no, the company might have mattered more than the books.",
      },
      {
        title: "Give the clue another chance",
        body: "Write one sentence that starts with “I’d like more…” and choose a small way to test it. If you want more company, ask someone if they’d like to join you on a short errand. If you’re unsure, keep noticing for a few days before making a plan.",
      },
    ],
    example: {
      title: "Two walks, two different days",
      body: "I wanted the walk home with my neighbour to last longer. I was relieved when my walk to the store ended. Was it the company or the slower pace? Tonight I’ll jot down another pair of moments before I put my phone away.",
    },
    review: "After a week, go back to the words you underlined. Pick one you still care about. If nothing repeats, that’s useful too. Try a different question next time, such as “What do I wish someone had helped me with?” You’re allowed to change your mind.",
  },
  work: {
    opening: "A job title can hide the parts of the work you would actually spend your day doing. Before making a big commitment, borrow fifteen minutes and try one of those tasks for yourself.",
    steps: [
      {
        title: "Choose a task you can actually do",
        body: "Write the role at the top of a page. Underneath it, list a few things someone in that role produces on an ordinary day. A teacher might write an explanation, give feedback or plan a lesson. Pick a task you can try safely on your own using made-up or public material.",
      },
      {
        title: "Make one small sample",
        body: "Set a short timer. If you’re considering teaching, choose a task you know well and write three instructions for a beginner. Follow your own instructions exactly. Put a mark beside the first place you had to supply information that was missing.",
      },
      {
        title: "Separate the work from the result",
        body: "Write down how it felt while you were doing the task and how it felt to be finished. You might love a neat guide and dislike writing one. You might discover that you enjoy spotting where a learner would get stuck more than explaining a whole process.",
      },
    ],
    example: {
      title: "Could I teach this?",
      body: "After lunch on my next workday, I’ll spend fifteen minutes explaining how to organise a shared folder. I’ll use imaginary files. If lunch runs short, I’ll write just the first instruction and mark what a beginner would need to know.",
    },
    review: "A sample tells you about a task, not an entire career. If you’re curious enough to repeat it, ask someone in the role how much of their week that task takes. If you disliked it, change one condition or try a different task before drawing a conclusion.",
  },
  create: {
    opening: "A sketchbook can sit unopened for months while you wait for a free afternoon. Pick a project small enough to finish between two things you already do.",
    steps: [
      {
        title: "Choose a moment that already happens",
        body: "Think of an ordinary pause. The kettle boils. The bus arrives in five minutes. The last dish goes on the rack. Pick a moment when you have a little attention to spare. If the start of your day is unpredictable, choose an event instead of a clock time.",
      },
      {
        title: "Decide what counts as finished",
        body: "Choose one subject, one tool and a stopping point. Draw your cup in five minutes, write two lines about the view, or record a few bars of a tune. Put the tool where you’ll see it. You can stop at the time you chose even if you want to keep going.",
      },
      {
        title: "Plan for an interruption",
        body: "Choose an even smaller version that still includes the part you enjoy. A single outline works if you like looking closely. If it’s the colour you love, try mixing one shade instead. A day you miss creates no extra work for tomorrow.",
      },
    ],
    example: {
      title: "One breakfast sketch",
      body: "After breakfast I’ll draw one object on the table for five minutes. The pencil will live beside my keys. If I need to leave sooner, I’ll draw just the outline. Afterwards I’ll write down one detail I usually rush past.",
    },
    review: "Look at what you made during the week. Which part would you willingly repeat? If the only thing that got in the way was finding the pencil, start there. If drawing felt like an obligation, try a different medium or let the experiment rest.",
  },
};
