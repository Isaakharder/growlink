import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { yieldRoutes } from "./yieldFixtures";

// A week with data that has no recorded week on either side can't be part of
// a line (gaps are never bridged), so the full-screen chart marks it with a
// dot. Real Recharts output; only the container is given a size, since jsdom
// does no layout.

// Charts skip their draw-in animation (which jsdom can't run) under reduced motion.
vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  })) as unknown as typeof window.matchMedia;
});
const server = vi.hoisted(() => ({ route: (_path: string): { status: number; body?: unknown } => ({ status: 404 }) }));
vi.mock("../../../lib/api", () => ({
  apiFetch: async (path: string) => {
    const reply = server.route(path);
    return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.body };
  }
}));
vi.mock("recharts", async () => {
  const actual = await vi.importActual<typeof import("recharts")>("recharts");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactNode }) =>
      isValidElement(children) ? cloneElement(children as ReactElement<{ width: number; height: number }>, { width: 390, height: 500 }) : <>{children}</>
  };
});

import YieldPage, { isolatedPointIndexes } from "../YieldPage";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  server.route = yieldRoutes();
});

describe("isolated chart points", () => {
  it("finds weeks with a value but no valued neighbour on either side", () => {
    const points = [
      { label: "W1 2030", sortKey: 203001, a: 1 },
      { label: "W2 2030", sortKey: 203002 },
      { label: "W3 2030", sortKey: 203003, a: 2 },
      { label: "W4 2030", sortKey: 203004, a: 3 },
      { label: "W5 2030", sortKey: 203005, b: 9 },
      { label: "W6 2030", sortKey: 203006, a: 4 }
    ];
    expect([...isolatedPointIndexes(points, "a")]).toEqual([0, 5]);
    expect([...isolatedPointIndexes(points, "b")]).toEqual([4]);
    expect([...isolatedPointIndexes(points, "none")]).toEqual([]);
  });

  it("draws a dot for an isolated week and leaves the gap before it unbridged", async () => {
    const user = userEvent.setup();
    render(<YieldPage />);
    await user.click(await screen.findByRole("button", { name: "Open kg / m² Over Time full screen" }));
    const dialog = await screen.findByRole("dialog", { name: "kg / m² Over Time" });

    // Plot Cadalora alone: weeks W10 (last year), W10, W11, then nothing in
    // W12, then W20 on its own.
    await user.click(within(dialog).getByRole("button", { name: /^Varieties / }));
    await user.click(within(dialog).getByRole("checkbox", { name: "All" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Cadalora" }));

    const svg = dialog.querySelector("svg.recharts-surface")!;
    const dots = svg.querySelectorAll("circle.iosws-chart-dot");
    expect(dots).toHaveLength(1);
    const tickX = (label: string) =>
      Number(Array.from(svg.querySelectorAll(".recharts-cartesian-axis-tick-value")).find((t) => t.textContent === label)!.getAttribute("x"));
    // The line is W10 → W10 → W11, then stops: W20 is only a lone moveto
    // (nothing drawn), so the gap over W12 is never bridged.
    const subpaths = svg.querySelector("path.recharts-line-curve")!.getAttribute("d")!.split("M").filter(Boolean);
    expect(subpaths).toHaveLength(2);
    expect(Number(subpaths[0].split(/[C,L ]/).filter(Boolean).at(-2))).toBe(tickX("W11"));
    const lone = /^([\d.]+),([\d.]+)Z$/.exec(subpaths[1]);
    expect(lone).not.toBeNull();
    // The dot sits exactly on that week, which is W20.
    expect(Number(dots[0].getAttribute("cx"))).toBe(tickX("W20"));
    expect(Number(dots[0].getAttribute("cx"))).toBe(Number(lone![1]));
    expect(Number(dots[0].getAttribute("cy"))).toBe(Number(lone![2]));
  });
});
