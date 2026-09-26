import { afterEach, describe, expect, it, vi } from "vitest";
import { tpbMovies, tpbTv } from "./piratebay";

function item(category: number, n: number) {
  return { id: String(n), name: `Release ${n}`, info_hash: n.toString(16).padStart(40, "a"),
    seeders: "1", leechers: "0", num_files: "1", size: "100", added: "1700000000", category: String(category) };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("Pirate Bay categories", () => {
  it.each([
    [tpbTv, [205, 208, 212], [207, 211]],
    [tpbMovies, [201, 207, 211], [208, 212]],
  ] as const)("%# keeps its SD, HD and UHD/4k categories only", async (source, kept, dropped) => {
    const items = [...kept, ...dropped].map((c, i) => item(c, i + 1));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(items), { status: 200 })));
    const results = await source.search("anything");
    expect(results.map((r) => r.name)).toEqual(kept.map((_, i) => `Release ${i + 1}`));
  });
});
