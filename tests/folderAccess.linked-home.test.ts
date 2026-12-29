import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveFolderAccess } from "../core/src/memory/folderAccess.js";

/**
 * A home reached through a link (macOS: /var is /private/var): a folder hidden before it exists must be hidden by the
 * real path too, which is how the index compares the files it later finds there.
 */
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("a hidden folder not there yet, under a linked home", () => {
  it("is spelled by the link and by the real path", () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mordomo-linked-")));
    made.push(base);
    fs.mkdirSync(path.join(base, "real"));
    fs.symlinkSync(path.join(base, "real"), path.join(base, "link"));
    const hidden = path.join(base, "link", "later");
    const access = resolveFolderAccess({
      paths: { home: path.join(base, "link") },
      settings: { folderAccess: [{ path: hidden, agents: "hide", devices: "hide" }], indexedFolders: [] },
    } as never);
    expect(access.rules("devices").flatMap((r) => r.spellings)).toContain(path.join(base, "real", "later"));
  });
});
