import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EVENT_STATUSES } from "@eventflow/shared";
import { StatusBadge } from "./status-badge";

describe("StatusBadge", () => {
  it.each([
    ["PENDING", "Pending"],
    ["PROCESSING", "Processing"],
    ["RETRYING", "Retrying"],
    ["SUCCEEDED", "Succeeded"],
    ["DEAD", "Dead"],
  ] as const)("shows %s as the word %s", (status, label) => {
    render(<StatusBadge status={status} />);
    const badge = screen.getByText(label);
    expect(badge.getAttribute("data-status")).toBe(status);
  });

  it("gives every status its own colour", () => {
    const classes = EVENT_STATUSES.map((status) => {
      const { container, unmount } = render(<StatusBadge status={status} />);
      const className = container.querySelector("[data-status]")?.className ?? "";
      unmount();
      return className;
    });
    expect(new Set(classes).size).toBe(EVENT_STATUSES.length);
  });

  it("marks DEAD in red and SUCCEEDED in green", () => {
    render(<StatusBadge status="DEAD" />);
    render(<StatusBadge status="SUCCEEDED" />);
    expect(screen.getByText("Dead").className).toMatch(/red/);
    expect(screen.getByText("Succeeded").className).toMatch(/emerald/);
  });
});
