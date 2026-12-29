import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { SimulateResponse } from "@eventflow/shared";
import { ApiError, simulate } from "@/lib/api";
import { SimulateBar } from "./simulate-bar";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  simulate: vi.fn(),
}));

const EVENT_ID = "3f6c1a2b-0000-4000-8000-000000000001";

describe("SimulateBar", () => {
  beforeEach(() => {
    vi.mocked(simulate).mockReset();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.warning).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  it("has the three scenarios", () => {
    render(<SimulateBar />);
    for (const name of ["Valid", "Duplicate", "Downstream failure"]) {
      expect(screen.getByRole("button", { name })).toBeDefined();
    }
  });

  it("Valid: sends only the scenario name and shows 202 in a toast", async () => {
    vi.mocked(simulate).mockResolvedValue({
      scenario: "valid",
      eventId: EVENT_ID,
      deliveries: [{ status: 202, body: { eventId: EVENT_ID, status: "accepted" } }],
    } satisfies SimulateResponse);
    render(<SimulateBar />);

    await userEvent.click(screen.getByRole("button", { name: "Valid" }));

    expect(simulate).toHaveBeenCalledWith("valid");
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    const [title, options] = vi.mocked(toast.success).mock.calls[0] ?? [];
    expect(title).toBe("Valid: 202 Accepted");
    expect(String((options as { description: string }).description)).toContain("3f6c1a2b");
  });

  it("Duplicate: shows both status codes, 202 then 200", async () => {
    vi.mocked(simulate).mockResolvedValue({
      scenario: "duplicate",
      eventId: EVENT_ID,
      deliveries: [
        { status: 202, body: { eventId: EVENT_ID, status: "accepted" } },
        { status: 200, body: { eventId: EVENT_ID, status: "duplicate" } },
      ],
    });
    render(<SimulateBar />);

    await userEvent.click(screen.getByRole("button", { name: "Duplicate" }));

    expect(simulate).toHaveBeenCalledWith("duplicate");
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(vi.mocked(toast.success).mock.calls[0]?.[0]).toBe(
      "Duplicate: 202 Accepted, then 200 OK",
    );
  });

  it("disables the buttons while a request is running", async () => {
    let finish: (value: SimulateResponse) => void = () => undefined;
    vi.mocked(simulate).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<SimulateBar />);

    await userEvent.click(screen.getByRole("button", { name: "Downstream failure" }));
    for (const button of screen.getAllByRole("button")) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
    finish({
      scenario: "downstream_failure",
      eventId: EVENT_ID,
      deliveries: [{ status: 202, body: {} }],
    });
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Valid" }) as HTMLButtonElement).disabled).toBe(false),
    );
    expect(vi.mocked(toast.success).mock.calls[0]?.[0]).toBe("Downstream failure: 202 Accepted");
  });

  it("shows a plain rate-limit message on 429", async () => {
    vi.mocked(simulate).mockRejectedValue(new ApiError("Rate limit", 429, 42));
    render(<SimulateBar />);

    await userEvent.click(screen.getByRole("button", { name: "Valid" }));

    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
    const options = vi.mocked(toast.warning).mock.calls[0]?.[1] as { description: string };
    expect(options.description).toMatch(/Rate limit reached/);
    expect(options.description).toMatch(/42 s/);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows other failures as an error", async () => {
    vi.mocked(simulate).mockRejectedValue(new ApiError("The API is not reachable.", 0));
    render(<SimulateBar />);

    await userEvent.click(screen.getByRole("button", { name: "Valid" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(vi.mocked(toast.error).mock.calls[0]?.[1]).toEqual({
      description: "The API is not reachable.",
    });
  });
});
