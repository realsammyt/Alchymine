import { render, screen } from "@testing-library/react";
import { usePathname } from "next/navigation";
import SiteExtras from "../SiteExtras";

jest.mock("next/navigation", () => ({ usePathname: jest.fn() }));
jest.mock("@/components/chat/ChatBubble", () => {
  throw new Error("ChunkLoadError");
});
const at = (path: string) => {
  jest.mocked(usePathname).mockReturnValue(path);
  return render(<SiteExtras />);
};

it.each(["/", "/purpose", "/guides/after-a-big-change", "/login", "/admin/growth"])(
  "adds nothing to the standalone page %s",
  (path) => expect(at(path).container).toBeEmptyDOMElement(),
);

it("keeps the page and the other extras when one can't be downloaded", async () => {
  at("/dashboard");
  expect(await screen.findByRole("button", { name: "Open feedback form" })).toBeVisible();
});
