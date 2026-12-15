import { fireEvent, render, screen } from "@testing-library/react";
import { reassessProfile } from "@/lib/api";
import { PlanGateError } from "@/lib/planGate";
import CreativeReassessment, { creativeAnswers } from "../CreativeReassessment";

jest.mock("@/lib/api", () => ({ reassessProfile: jest.fn() }));

const mockSave = jest.mocked(reassessProfile);
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
beforeEach(() => {
  mockSave.mockReset().mockResolvedValue({ system: "creative", status: "success", narrative: null, updated_data: {} });
});

function fill() {
  render(<CreativeReassessment userId="user-1" />);
  fireEvent.click(screen.getByRole("button", { name: /deepen/i }));
  screen.getAllByRole("radio", { name: /5\. Strongly agree/ }).forEach(control => fireEvent.click(control));
  fireEvent.change(screen.getByRole("combobox", { name: /sensory mode/ }), { target: { value: "musical" } });
  fireEvent.change(screen.getByRole("combobox", { name: /creatively alive/ }), { target: { value: "evening" } });
}
function update() {
  fireEvent.click(screen.getByRole("button", { name: "Update profile" }));
}

it.each([[1, 1, 0], [2, 0.75, 0.25], [3, 0.5, 0.5], [4, 0.25, 0.75], [5, 0, 1]])(
  "maps rating %i to the correct endpoints of the engine axes", (rating, inverse, forward) => {
    expect(creativeAnswers({ dna_structure_1: rating, dna_collab_2: rating, dna_convergent_1: rating }))
      .toMatchObject({ dna_structure_1: inverse, dna_collab_2: inverse, dna_convergent_1: forward });
  }
);

it("saves scaled answers and choices without asking for a paid narrative by default", async () => {
  fill();
  update();
  expect(await screen.findByRole("status")).toHaveTextContent(/profile updated/);
  expect(mockSave).toHaveBeenCalledWith("user-1", "creative", {
    dna_structure_1: 0, dna_structure_2: 0, dna_collab_1: 0, dna_collab_2: 0, dna_convergent_1: 1, dna_convergent_2: 1,
    creative_peak: "evening", primary_sensory_mode: "musical",
  }, false);
});

it.each(["plan_upgrade_required", "plan_allowance_reached"] as const)(
  "retains answers and offers the free path after %s", async code => {
    mockSave.mockRejectedValueOnce(new PlanGateError(code, "Plan limit"));
    fill();
    const choice = screen.getByRole("checkbox", { name: /AI reflection/ });
    fireEvent.click(choice);
    update();
    expect(await screen.findByRole("status")).toHaveTextContent("Plan limit");
    expect(screen.getByRole("link", { name: "See plans" })).toHaveAttribute("href", "/pricing");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mockSave).toHaveBeenCalledWith("user-1", "creative", expect.anything(), true);
    fireEvent.click(choice);
    update();
    await screen.findByText(/Creative profile updated/);
    expect(mockSave).toHaveBeenLastCalledWith("user-1", "creative", mockSave.mock.calls[0][2], false);
  }
);

it("retains answers after a network error and renders a requested reflection as plain text", async () => {
  mockSave.mockRejectedValueOnce(new Error("internal")).mockResolvedValueOnce({
    system: "creative", status: "success", narrative: "<b>Try a change</b>", updated_data: {},
  });
  fill();
  fireEvent.click(screen.getByRole("checkbox", { name: /AI reflection/ }));
  update();
  expect(await screen.findByRole("alert")).toHaveTextContent(/still here/);
  update();
  expect(await screen.findByText("<b>Try a change</b>")).toBeVisible();
});
