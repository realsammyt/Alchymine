import { act, render, screen } from "@testing-library/react";
import { usePathname } from "next/navigation";
import SiteExtras from "../SiteExtras";

jest.mock("next/navigation", () => ({ usePathname: jest.fn() }));
// Jest resolves next/dynamic to a loader that hides failures. The app's one
// throws them, as React.lazy does.
jest.mock("next/dynamic", () => (load: () => Promise<{ default: React.ComponentType }>) => {
  const { lazy, Suspense } = jest.requireActual("react");
  const Lazy = lazy(load);
  return function Dynamic() {
    return <Suspense fallback={null}><Lazy /></Suspense>;
  };
});
jest.mock("@/components/chat/ChatBubble", () => {
  throw new Error("ChunkLoadError");
});
const at = (path: string) => {
  jest.mocked(usePathname).mockReturnValue(path);
  return render(<SiteExtras />);
};

it.each(["/", "/purpose", "/guides/after-a-big-change", "/login", "/admin/growth"])(
  "adds nothing to the standalone page %s",
  async (path) => {
    const { container } = at(path);
    await act(async () => {});
    expect(container).toBeEmptyDOMElement();
  },
);

it("keeps the page and the other extras when one can't be downloaded", async () => {
  at("/dashboard");
  expect(await screen.findByRole("button", { name: "Open feedback form" })).toBeVisible();
});
