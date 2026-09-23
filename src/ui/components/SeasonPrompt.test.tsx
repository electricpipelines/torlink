import { afterEach, describe, expect, it, vi } from "vitest";
import { render, cleanup } from "ink-testing-library";
import { SeasonPrompt } from "./SeasonPrompt";

afterEach(cleanup);
describe("follow season form", () => {
  it("validates numbers, collects settings and requires review before following", async () => {
    const submit = vi.fn();
    const ui = render(<SeasonPrompt width={78} query="Example Show" onSubmit={submit} onCancel={vi.fn()} />);
    const press = async (key: string) => { ui.stdin.write(key); await new Promise((resolve) => setTimeout(resolve, 40)); };
    const frame = async (text: string) => vi.waitFor(() => expect(ui.lastFrame()).toContain(text));
    await frame("show title");
    await press("\r"); await frame("season (1–99)");
    await press("\u0015"); await press("0"); await press("\r");
    await frame("Season must be a whole number"); expect(submit).not.toHaveBeenCalled();
    await press("\u0015"); await press("2"); await press("\r");
    await frame("starting episode");
    await press("\u0015"); await press("3"); await press("\r"); await frame("quality");
    await press("\u001b[B"); await frame("› 720p");
    await press("\u001b[B"); await frame("› 1080p");
    await press("\r"); await frame("review");
    expect(submit).not.toHaveBeenCalled(); expect(ui.lastFrame()).toContain("TPB TV");
    await press("\r");
    await vi.waitFor(() => expect(submit).toHaveBeenCalledWith({ show: "Example Show", season: 2, startingEpisode: 3, quality: "1080p" }));
  });
  it("cancels without creating a follow", async () => {
    const cancel = vi.fn(); const submit = vi.fn();
    const ui = render(<SeasonPrompt width={78} query="" onSubmit={submit} onCancel={cancel} />);
    await vi.waitFor(() => expect(ui.lastFrame()).toContain("show title"));
    ui.stdin.write("\u001b");
    await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
    expect(submit).not.toHaveBeenCalled();
  });
});
