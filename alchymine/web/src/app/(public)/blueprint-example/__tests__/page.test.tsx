import { render, screen } from "@testing-library/react";
import BlueprintExamplePage, { metadata } from "../page";

it("answers what a Blueprint adds and labels Sam as fictional", () => {
  render(<BlueprintExamplePage />);
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
    "What would a Blueprint add?",
  );
  expect(screen.getByRole("note")).toHaveTextContent(/Sam is fictional/);
  expect(screen.getByRole("note")).toHaveTextContent(
    /isn’t output from Alchymine, a customer’s story or an offer for sale/,
  );
  expect(screen.getByText(/proposed, \$33 once/)).toBeInTheDocument();
  expect(screen.getByText(/Sam and Jo are invented/)).toBeInTheDocument();
});

it("works one question through all five systems to a decision", () => {
  render(<BlueprintExamplePage />);
  for (const system of [
    "Personalized Intelligence",
    "Ethical Healing",
    "Generational Wealth",
    "Creative Development",
    "Perspective Enhancement",
  ]) {
    expect(screen.getByRole("heading", { level: 4, name: system })).toBeInTheDocument();
  }
  expect(screen.getByText(/darn a small hole in a sweater/)).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Sam’s decision" })).toBeInTheDocument();
  expect(screen.getByText(/Repeat, with one change/)).toBeInTheDocument();
});

it("links to the free starter and proposed plans without a form", () => {
  const { container } = render(<BlueprintExamplePage />);
  expect(screen.getByRole("link", { name: "Try the teaching experiment" })).toHaveAttribute(
    "href",
    "/purpose#try-work",
  );
  expect(screen.getByRole("link", { name: "Compare proposed plans" })).toHaveAttribute(
    "href",
    "/pricing#plans",
  );
  expect(container.querySelector("form, input, button, script")).toBeNull();
});

it("keeps to the house style and avoids invented numbers", () => {
  const { container } = render(<BlueprintExamplePage />);
  expect(container.textContent).not.toMatch(/[—–;:%]/);
  expect(String(metadata.alternates?.canonical)).toMatch(/\/blueprint-example$/);
});
