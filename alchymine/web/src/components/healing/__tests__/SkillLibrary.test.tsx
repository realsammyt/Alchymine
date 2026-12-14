import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import SkillLibrary from "../SkillLibrary";
import type { HealingSkill } from "@/lib/api";

const mockList = jest.fn();
const mockGet = jest.fn();

// Only the two routes are stubbed; the drawer the library opens is the
// real one, so these tests exercise what a person actually clicks.
jest.mock("@/lib/api", () => ({
  ...jest.requireActual("@/lib/api"),
  listHealingSkills: (...args: unknown[]) => mockList(...args),
  getHealingSkill: (...args: unknown[]) => mockGet(...args),
}));

function skill(
  name: string,
  modality: string,
  duration: number,
  extra: Partial<HealingSkill> = {},
): HealingSkill {
  return {
    name,
    modality,
    title: `${name} title`,
    description: `About ${name}.`,
    steps: [`First step of ${name}`, `Second step of ${name}`],
    evidence_rating: "B",
    contraindications: [],
    duration_minutes: duration,
    license: "CC-BY-NC-SA-4.0",
    attribution: "Alchymine Contributors",
    source_url: null,
    bundled: true,
    ...extra,
  };
}

const BOX = skill("box", "breathwork", 6, {
  title: "Box Breathing",
  description: "A steady counted breath.",
  contraindications: ["severe asthma during an active flare"],
});
const PNI = skill("pni", "pni_mapping", 10, { title: "Stress Journal" });
const WALK = skill("walk", "nature_healing", 30, {
  title: "Slow Walk",
  license: "CC-BY-4.0",
  attribution: "Someone Else",
  source_url: "https://example.org/walk",
  bundled: false,
});
const NIDRA = skill("nidra", "consciousness_journey", 35, {
  title: "Yoga Nidra",
  evidence_rating: "D",
});
const THREE = [BOX, PNI, WALK];

function eight(): HealingSkill[] {
  return Array.from({ length: 8 }, (_, i) =>
    skill(`s${i}`, "breathwork", 5 + i, { title: `Practice ${i}` }),
  );
}

function byName(skills: HealingSkill[], name: string): HealingSkill {
  return skills.find((s) => s.name === name)!;
}

async function renderWith(skills: HealingSkill[]) {
  mockList.mockResolvedValue(skills);
  mockGet.mockImplementation((name: string) =>
    Promise.resolve(byName(skills, name)),
  );
  render(<SkillLibrary />);
  await screen.findByText(/Showing|No practices/);
}

function cardButton(title: string) {
  return screen.getByRole("button", { name: title });
}

beforeAll(() => {
  // jsdom has no layout, so no scrollIntoView.
  Element.prototype.scrollIntoView = jest.fn();
});

afterEach(() => {
  jest.clearAllMocks();
  document.body.style.overflow = "";
  window.location.hash = "";
});

describe("SkillLibrary", () => {
  it("lists what the API returns, quickest first, with a count from the data", async () => {
    await renderWith(THREE);

    expect(screen.getByRole("status")).toHaveTextContent(
      "Showing 3 of 3 practices",
    );
    const titles = within(screen.getByRole("list"))
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(titles).toEqual(["Box Breathing", "Stress Journal", "Slow Walk"]);
    expect(mockList).toHaveBeenCalledWith(undefined, expect.any(AbortSignal));
  });

  it("offers only the modalities present, in readable words", async () => {
    await renderWith(THREE);

    const options = within(screen.getByLabelText("Type"))
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toEqual([
      "All types",
      "Breathwork",
      "Nature healing",
      "PNI mapping",
    ]);
  });

  it("searches title, description and modality", async () => {
    await renderWith(THREE);
    const search = screen.getByLabelText("Search");

    fireEvent.change(search, { target: { value: "counted" } });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Showing 1 of 3 practices",
    );
    expect(cardButton("Box Breathing")).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "  NATURE " } });
    expect(cardButton("Slow Walk")).toBeInTheDocument();
    expect(screen.queryByText("Box Breathing")).not.toBeInTheDocument();
  });

  it("filters by type", async () => {
    await renderWith(THREE);

    fireEvent.change(screen.getByLabelText("Type"), {
      target: { value: "pni_mapping" },
    });
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(cardButton("Stress Journal")).toBeInTheDocument();
  });

  it("filters by the time someone has, inclusive of the limit", async () => {
    await renderWith([...THREE, NIDRA]);

    fireEvent.change(screen.getByLabelText("Time"), {
      target: { value: "10" },
    });
    expect(screen.getAllByRole("listitem").map((li) => li.querySelector("h3")?.textContent)).toEqual([
      "Box Breathing",
      "Stress Journal",
    ]);

    fireEvent.change(screen.getByLabelText("Time"), {
      target: { value: "30" },
    });
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.queryByText("Yoga Nidra")).not.toBeInTheDocument();
  });

  it("says when nothing matches, and clearing puts everything back", async () => {
    await renderWith(THREE);

    fireEvent.change(screen.getByLabelText("Search"), {
      target: { value: "nothing like this" },
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "No practices match these filters.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByLabelText("Search")).toHaveValue("");
    expect(screen.getByLabelText("Search")).toHaveFocus();
  });

  it("keeps a long list short until asked, and shows all when filtering", async () => {
    await renderWith(eight());

    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    const toggle = screen.getByRole("button", { name: "Show all 8" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(toggle);
    expect(screen.getAllByRole("listitem")).toHaveLength(8);
    expect(screen.getByRole("button", { name: "Show fewer" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    fireEvent.change(screen.getByLabelText("Search"), {
      target: { value: "practice" },
    });
    expect(screen.getAllByRole("listitem")).toHaveLength(8);
    expect(screen.queryByRole("button", { name: /Show/ })).not.toBeInTheDocument();
  });

  it("has a plain empty state when the API has no practices", async () => {
    await renderWith([]);

    expect(
      screen.getByText("No practices are available right now."),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Search")).not.toBeInTheDocument();
  });

  it("shows loading, then an error with a retry that loads the list", async () => {
    let fail!: (e: Error) => void;
    mockList.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    render(<SkillLibrary />);
    expect(screen.getByText("Loading practices...")).toBeInTheDocument();

    fail(new Error("Service unavailable"));
    expect(await screen.findByText("Service unavailable")).toBeInTheDocument();

    mockList.mockResolvedValueOnce(THREE);
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    expect(await screen.findByText("Box Breathing")).toBeInTheDocument();
    expect(screen.queryByText("Service unavailable")).not.toBeInTheDocument();
  });

  it("is the #skills anchor and scrolls to itself when linked", async () => {
    window.location.hash = "#skills";
    await renderWith(THREE);

    const section = screen.getByRole("region", { name: "Healing practices" });
    expect(section).toHaveAttribute("id", "skills");
    expect(section.scrollIntoView).toHaveBeenCalled();
  });
});

describe("SkillLibrary opening the drawer", () => {
  it("opens the real drawer with cautions before steps, then returns focus", async () => {
    await renderWith(THREE);
    const opener = cardButton("Box Breathing");
    opener.focus();
    fireEvent.click(opener);

    const dialog = await screen.findByRole("dialog", { name: "Box Breathing" });
    expect(mockGet).toHaveBeenCalledWith("box", expect.any(AbortSignal));
    const cautions = within(dialog).getByTestId("skill-cautions");
    expect(cautions).toHaveTextContent("severe asthma during an active flare");
    const steps = within(dialog).getByRole("list", { name: "Practice steps" });
    expect(
      cautions.compareDocumentPosition(steps) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(dialog).getByTestId("skill-attribution")).toHaveTextContent(
      "Alchymine Contributors · CC-BY-NC-SA-4.0",
    );
    expect(within(dialog).getByText("Moderate (Controlled Studies)")).toBeInTheDocument();
    // No start button: there is nothing for it to start.
    expect(within(dialog).queryByText("Start Practice")).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe("hidden");

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.getByTestId("skill-detail-drawer")).toHaveClass(
        "invisible",
      ),
    );
    expect(opener).toHaveFocus();
    expect(document.body.style.overflow).toBe("");
  });

  it("credits an external skill's own license and source", async () => {
    await renderWith(THREE);
    fireEvent.click(cardButton("Slow Walk"));

    const dialog = await screen.findByRole("dialog", { name: "Slow Walk" });
    expect(within(dialog).getByTestId("skill-attribution")).toHaveTextContent(
      /Someone Else · CC-BY-4\.0/,
    );
    expect(within(dialog).getByRole("link", { name: /source/i })).toHaveAttribute(
      "href",
      "https://example.org/walk",
    );
  });

  it("never shows one skill's content under another's request", async () => {
    await renderWith(THREE);
    fireEvent.click(cardButton("Box Breathing"));
    await screen.findByRole("dialog", { name: "Box Breathing" });
    fireEvent.click(screen.getByTestId("drawer-close"));

    mockGet.mockRejectedValueOnce(new Error("Skill not found: pni"));
    fireEvent.click(cardButton("Stress Journal"));

    expect(await screen.findByTestId("drawer-error")).toBeInTheDocument();
    expect(screen.queryByText("First step of box")).not.toBeInTheDocument();
    expect(screen.queryByTestId("skill-cautions")).not.toBeInTheDocument();
  });
});
