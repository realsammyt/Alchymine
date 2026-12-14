import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import IntakePage from "../page";
import { getProfile, saveIntake } from "@/lib/api";

const push = jest.fn();
const router = { push, replace: jest.fn() };

jest.mock("next/navigation", () => ({
  useRouter: () => router,
}));

jest.mock("@/lib/api", () => ({
  getProfile: jest.fn(),
  saveIntake: jest.fn(),
}));

jest.mock("@/lib/AuthContext", () => ({
  useAuth: () => ({ user: { id: "user-1" }, isLoading: false }),
}));

jest.mock("@/components/shared/ProtectedRoute", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock("@/components/shared/MotionReveal", () => {
  const Pass = ({ children }: { children: React.ReactNode }) => <>{children}</>;
  return { MotionReveal: Pass, MotionStagger: Pass, MotionStaggerItem: Pass };
});

const getProfileMock = getProfile as jest.Mock;
const saveIntakeMock = saveIntake as jest.Mock;

function fillRequired() {
  fireEvent.change(screen.getByLabelText(/full name/i), { target: { value: "Test Person" } });
  fireEvent.change(screen.getByLabelText(/birth date/i), { target: { value: "1990-01-01" } });
  fireEvent.click(screen.getByRole("button", { name: /career growth/i }));
}

async function submit() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /continue to assessment/i }));
  });
}

beforeEach(() => {
  push.mockReset();
  getProfileMock.mockReset();
  saveIntakeMock.mockReset().mockResolvedValue({});
});

afterEach(() => {
  sessionStorage.clear();
  jest.restoreAllMocks();
});

describe("IntakePage save (#343)", () => {
  it("leaves empty optional fields out when the saved profile could not load", async () => {
    getProfileMock.mockRejectedValue(Object.assign(new Error("boom"), { status: 500 }));
    render(<IntakePage />);
    await waitFor(() => expect(getProfileMock).toHaveBeenCalled());

    fillRequired();
    await submit();

    // As sent on the wire: an undefined field is not in the JSON body.
    const sent = JSON.parse(JSON.stringify(saveIntakeMock.mock.calls[0][1]));
    expect(sent).not.toHaveProperty("birth_time");
    expect(sent).not.toHaveProperty("birth_city");
    expect(push).toHaveBeenCalledWith("/discover/assessment");
  });

  it("clears an optional field the person emptied once the profile is known", async () => {
    getProfileMock.mockResolvedValue({
      id: "user-1",
      intake: {
        full_name: "Test Person",
        birth_date: "1990-01-01",
        birth_city: "Toronto",
        intention: "career",
        intentions: ["career"],
      },
    });
    render(<IntakePage />);
    await waitFor(() => expect(screen.getByLabelText(/birth city/i)).toHaveValue("Toronto"));

    fireEvent.change(screen.getByLabelText(/birth city/i), { target: { value: "" } });
    await submit();

    expect(saveIntakeMock.mock.calls[0][1].birth_city).toBeNull();
  });

  it("only advances after saving and never keeps identifying details in the tab", async () => {
    getProfileMock.mockRejectedValue(Object.assign(new Error("none"), { status: 404 }));
    render(<IntakePage />);
    fillRequired();
    await submit();

    expect(sessionStorage.getItem("alchymine_intake")).toBeNull();
    expect(saveIntakeMock).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({ full_name: "Test Person" }),
    );
    expect(push).toHaveBeenCalledWith("/discover/assessment");
  });

  it("preserves what the member typed before a delayed profile read resolved", async () => {
    let resolve!: (response: object) => void;
    getProfileMock.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    render(<IntakePage />);
    fillRequired();
    await act(async () => resolve({ id: "user-1", intake: { full_name: "Old Name" } }));
    expect(screen.getByLabelText(/full name/i)).toHaveValue("Test Person");
    expect(screen.getByRole("link", { name: /skip these details/i })).toHaveAttribute(
      "href",
      "/discover/assessment",
    );
  });

  it("keeps the form on a rejected save even if storage works", async () => {
    getProfileMock.mockResolvedValue({ id: "user-1", intake: null });
    saveIntakeMock.mockRejectedValueOnce(new Error("private diagnostic"));
    render(<IntakePage />);
    fillRequired();
    await submit();
    expect(screen.getByRole("alert")).toHaveTextContent(/still here/i);
    expect(screen.getByRole("alert")).not.toHaveTextContent("private diagnostic");
    expect(push).not.toHaveBeenCalled();
  });

  it("waits for the server save when storage is blocked, and stays put if it fails", async () => {
    getProfileMock.mockRejectedValue(Object.assign(new Error("none"), { status: 404 }));
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    saveIntakeMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<IntakePage />);
    fillRequired();

    await submit();

    expect(screen.getByRole("alert")).toHaveTextContent(/still here/i);
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/full name/i)).toHaveValue("Test Person");

    await submit();
    expect(push).toHaveBeenCalledWith("/discover/assessment");
  });
});
