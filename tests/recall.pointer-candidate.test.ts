import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runWorld, type Json } from "./helpers/memoriaWorld.js";

/**
 * A file that is one of the k best is answered even when an earlier one links to it and the link is not taken (its
 * section scores no higher). The order of equal scores is the files' time, set here so the linking file comes first.
 */
describe("recall: a candidate an earlier answer links to", () => {
  it("is still answered when the link is not followed", async () => {
    const w = await runWorld("mordomo-recall-pointer-");
    try {
      const notes = path.join(w.memory, "notes");
      const put = (name: string, extra: string, at: number) => {
        const file = w.put(path.join(notes, name), `# T\n\n## Girafa\n\nA girafa come folhas.${extra}\n`);
        fs.utimesSync(file, at, at);
        return file;
      };
      const a = put("a.md", "", 2_000_000);
      put("b.md", "", 1_000_000);
      const c = put("c.md", " Veja [a](a.md).", 3_000_000);
      await w.index();
      const res = await w.call("GET", "/api/memory/recall?q=girafa&k=2&record=false");
      expect((res.body.answerContext as Json[]).map((x) => x.path).sort()).toEqual([a, c]);
    } finally {
      await w.close();
    }
  });
});
