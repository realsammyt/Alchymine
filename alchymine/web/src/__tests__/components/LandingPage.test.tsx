import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import LandingPage from "@/app/page";
import { joinWaitlist } from "@/lib/api";
import { GUEST_PATH_KEY } from "@/lib/purposeStorage";

const mockReplace = jest.fn();
let mockMember = false;
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace }),
}));
jest.mock("@/lib/AuthContext", () => ({
  useAuth: () => ({ user: mockMember ? { id: "test" } : null, isLoading: false }),
}));
jest.mock("@/lib/api", () => ({ joinWaitlist: jest.fn() }));

beforeEach(() => {
  mockMember = false;
  localStorage.clear();
  jest.clearAllMocks();
});

it("offers a free path before sign-up and keeps beta access and sign-in available", () => {
  render(<LandingPage />);
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Find a direction that feels like yours.");
  expect(screen.getByRole("link", { name: "Explore my purpose" })).toHaveAttribute("href", "/purpose");
  expect(screen.getByText(/No account or assessment needed/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
  expect(screen.getByRole("link", { name: "Create account" })).toHaveAttribute("href", "/signup");
});

it("shows what a plan means in different situations", () => {
  render(<LandingPage />);
  expect(screen.getByText(/saved me a seat/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: "Changing work" }));
  expect(screen.getByText(/explore teaching/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: "Making time to create" }));
  expect(screen.getByText(/draw just its outline/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Try it with my own example" })).toHaveAttribute("href", "/purpose");
});

it("distinguishes five supporting systems and the privacy promise", () => {
  render(<LandingPage />);
  for (const label of ["Personalized Intelligence", "Ethical Healing", "Generational Wealth", "Creative Development", "Perspective Enhancement"]) {
    expect(screen.getByText(label).closest("details")).toBeTruthy();
  }
  expect(screen.getByText(/First, do no harm/i)).toBeInTheDocument();
  expect(screen.getByText(/don’t send your purpose notes to AI/i)).toBeInTheDocument();
});

it("offers to reopen a device path without displaying it", () => {
  localStorage.setItem(GUEST_PATH_KEY, "a private idea");
  render(<LandingPage />);
  expect(screen.getByRole("link", { name: "Return to my path" })).toHaveAttribute("href", "/purpose");
  expect(document.body.textContent).not.toContain("a private idea");
});

it("passes returning members to their dashboard", () => {
  mockMember = true;
  render(<LandingPage />);
  expect(mockReplace).toHaveBeenCalledWith("/dashboard");
});

it("keeps the email available to retry, then confirms a successful request", async () => {
  jest.mocked(joinWaitlist).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ message: "ok", already_registered: false });
  render(<LandingPage />);
  const field = screen.getByLabelText(/email address for waitlist/i);
  fireEvent.change(field, { target: { value: "person@example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Join" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/try again/i);
  expect(field).toHaveValue("person@example.com");
  fireEvent.click(screen.getByRole("button", { name: "Join" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/on the list/));
  expect(joinWaitlist).toHaveBeenLastCalledWith("person@example.com", "beta");
});
