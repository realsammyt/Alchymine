import { render, screen, within } from "@testing-library/react";
import HealingPage from "@/app/healing/page";

jest.mock("next/link", () => {
  return function MockLink({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
    [key: string]: unknown;
  }) {
    return (
      <a href={href} {...props}>
        {children}
      </a>
    );
  };
});

jest.mock("next/navigation", () => ({
  useRouter: jest.fn().mockReturnValue({ push: jest.fn(), replace: jest.fn() }),
  usePathname: jest.fn().mockReturnValue("/healing"),
}));

jest.mock("@/lib/AuthContext", () => ({
  useAuth: jest.fn().mockReturnValue({
    user: { id: "test-user", email: "test@example.com" },
    isLoading: false,
    logout: jest.fn(),
  }),
  AuthProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

jest.mock("@/lib/api", () => ({
  ...jest.requireActual("@/lib/api"),
  getProfile: jest.fn(() => Promise.reject(new Error("no profile"))),
  getHealingModalities: jest.fn(() =>
    Promise.resolve({ modalities: [], total: 0 }),
  ),
  getOutcomeSummary: jest.fn(() => new Promise(() => {})),
  listHealingSkills: jest.fn(() =>
    Promise.resolve([
      {
        name: "box",
        modality: "breathwork",
        title: "Box Breathing",
        description: "A steady counted breath.",
        steps: ["Sit."],
        evidence_rating: "B",
        contraindications: [],
        duration_minutes: 6,
        license: "CC-BY-NC-SA-4.0",
        attribution: "Alchymine Contributors",
        source_url: null,
        bundled: true,
      },
    ]),
  ),
}));

beforeAll(() => {
  Element.prototype.scrollIntoView = jest.fn();
});

describe("Healing page", () => {
  it("keeps crisis resources first, with the practices browser right after the header", async () => {
    render(<HealingPage />);
    await screen.findByRole("button", { name: "Box Breathing" });

    const crisis = screen.getByRole("heading", { name: "Crisis Resources" });
    const title = screen.getByRole("heading", { level: 1 });
    const skills = screen.getByRole("region", { name: "Healing practices" });
    const breathwork = screen.getByRole("heading", {
      name: /Breathwork Sessions/,
    });
    const follows = (a: Node, b: Node) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

    expect(follows(crisis, title)).toBe(true);
    expect(follows(title, skills)).toBe(true);
    expect(follows(skills, breathwork)).toBe(true);
    expect(skills).toHaveAttribute("id", "skills");
    expect(within(skills).getByText("Showing 1 of 1 practice")).toBeInTheDocument();
  });

  it("no longer invents placeholder modalities when the list is empty", async () => {
    render(<HealingPage />);
    await screen.findByRole("button", { name: "Box Breathing" });
    expect(screen.queryByText("Coming Soon")).not.toBeInTheDocument();
  });
});
