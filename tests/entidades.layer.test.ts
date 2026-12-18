import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { entityNorm, extractMentions, extractTerms } from "../core/src/memory/entityMentions.js";
import {
  CorrectionError,
  coMentionEdges,
  computeEntities,
  entityDetail,
  listEntities,
  liveMentions,
  nameCandidates,
  activeCorrections,
  nameSignature,
  readableRows,
  readCorrections,
  writeCorrection,
  type SuggestionChoice,
  normEntropy,
  passesGate,
  type CorrectionRow,
  type EntityView,
  type MentionRow,
} from "../core/src/memory/entities.js";
import { audienceView, deviceRedactor } from "../apps/api/src/access.js";
import { notesViewWorld, type NotesViewWorld } from "./helpers/notesViewWorld.js";

/**
 * .specs/features/cerebro-entidades-resumos, batch A, S1 at its own layer (doors 1 and 2): the term rule, the norm, the
 * stages of the dedup (the same norm, the gate, MinHash over the names' 3-grams), the shown name, the term threshold, the
 * hub, and the cache of the reader. Called with no HTTP, one case per row of each decision.
 */

const names = (content: string) => extractTerms(content).map((t) => t.name);

describe("C5 the term rule", () => {
  const rows: Array<[string, string, string[]]> = [
    ["consecutive words only", "Reunião com Banco Central do Brasil", ["Banco Central"]],
    ["at most 4 words", "Projeto Atlas Nova Fase Dois", ["Projeto Atlas Nova Fase"]],
    ["\\p{Lu}", "São Paulo", ["São Paulo"]],
    ["a leading stopword", "O Projeto Atlas", ["Projeto Atlas"]],
    ["each word has 2 letters", "A B", []],
    ["one word alone", "Reunião", []],
    ["separated only by spaces", "Ana, Bruno", []],
  ];
  for (const [row, text, want] of rows) {
    it(`C5 ${row}: ${text}`, () => {
      expect(names(text)).toEqual(want);
    });
  }
  it("C5 a leading stopword of 2 letters goes by the stopword rule alone: Os Projetos Atlas", () => {
    // `O` is out by the 2-letter rule already; `Os` is a word, and a stopword of the recall.
    expect(names("Os Projetos Atlas")).toEqual(["Projetos Atlas"]);
    expect(names("Novos Projetos Atlas")).toEqual(["Novos Projetos Atlas"]);
  });
});

describe("C6 where no term is taken", () => {
  const rows: Array<[string, string]> = [
    ["the front matter", "---\ntitle: Nota\nresumo: Banco Central\n---\ntexto comum\n"],
    ["a fenced block of backticks", "texto\n```\nBanco Central\n```\nfim\n"],
    ["a fenced block of tildes", "texto\n~~~\nBanco Central\n~~~\nfim\n"],
    ["an inline code span", "uso de `Banco Central` aqui\n"],
    ["a link's URL", "veja [x](Banco Central/a.md) depois\n"],
  ];
  for (const [row, text] of rows) {
    it(`C6 ${row}`, () => {
      expect(text).toContain("Banco Central");
      expect(names(text)).toEqual([]);
    });
  }
  it("C6 the link's text outside the URL is read", () => {
    expect(names("veja [Banco Central](notas/a.md) depois\n")).toEqual(["Banco Central"]);
  });
});

describe("C136 a wikilink's address is not read as a term (Landing 1a)", () => {
  const termRows = (content: string) =>
    extractMentions(content, "/n/nota.md")
      .filter((r) => r.proof === "termo")
      .map((r) => [r.line, r.name]);

  it("C136 [[Banco Central do Brasil]] gives no termo row at its line; the same words in plain text on another line give one", () => {
    expect(termRows("falei com [[Banco Central do Brasil]] hoje\n")).toEqual([]);
    expect(termRows("falei com [[Banco Central]] hoje\nvisita ao Banco Central ontem\n")).toEqual([
      [2, "Banco Central"],
    ]);
  });

  it("C136 [[x|Banco Central]]: the address x is not read and the label after | is (Landing 1a)", () => {
    expect(termRows("falei com [[x|Banco Central]] hoje\n")).toEqual([[1, "Banco Central"]]);
    // the address of the same link is a term-shaped phrase and still none
    expect(termRows("falei com [[Mesa Redonda|Banco Central]] hoje\n")).toEqual([[1, "Banco Central"]]);
    expect(extractTerms("falei com [[Mesa Redonda|Banco Central]] hoje\n")).toEqual([
      { name: "Banco Central", line: 1, column: 25 },
    ]);
  });

  it("C136 the address inside a Markdown link's parentheses is none either; the link's text is read", () => {
    expect(termRows("veja [nota](Banco Central do Brasil/a.md) depois\n")).toEqual([]);
    expect(termRows("veja [Mesa Redonda](Banco Central/a.md) depois\n")).toEqual([[1, "Mesa Redonda"]]);
  });
});

describe("C10 the norm", () => {
  const rows: Array<[string, string, string]> = [
    ["case and punctuation", "#Cliente-X", "cliente x"],
    ["case", "cliente x", "cliente x"],
    ["spaces together", "CLIENTE  X", "cliente x"],
    ["diacritics", "João", "joao"],
    ["NFC and width", "Ｃａｆé", "cafe"],
    ["punctuation as space", "a.b-c", "a b c"],
    ["cedilla", "Ç", "c"],
    ["empty", "", ""],
  ];
  for (const [row, name, want] of rows) {
    it(`C10 ${row}: ${JSON.stringify(name)}`, () => {
      expect(entityNorm(name)).toBe(want);
    });
  }
  it("C10 an empty name gives no row", () => {
    expect(entityNorm("...")).toBe("");
    const rows = extractMentions(
      '---\ntype: profile\ntitle: Ana Souza\naliases: ["...", Ana]\n---\ntexto\n',
      "/n/ana.md",
    );
    expect(rows.map((r) => r.name)).toEqual(["Ana Souza", "Ana"]);
  });
});

let rowSeq = 0;
/** One mention row as the index stores it, in file `src`. */
function mention(
  src: number,
  proof: MentionRow["proof"],
  kind: MentionRow["kind"],
  name: string,
  extra: Partial<MentionRow> = {},
): MentionRow {
  return {
    srcId: src,
    line: ++rowSeq,
    proof,
    kind,
    name,
    norm: entityNorm(name),
    path: `/notas/${src}.md`,
    title: proof === "nota" ? name : null,
    ...extra,
  };
}

const correction = (
  id: number,
  action: CorrectionRow["action"],
  a: string,
  b: string | null = null,
  name: string | null = null,
): CorrectionRow => ({
  id,
  action,
  a,
  b,
  name,
  createdAt: id,
  undoneAt: null,
});

describe("C11 stage 1, the same norm", () => {
  const pairs: Array<[string, MentionRow[], string]> = [
    [
      "perfil over termo",
      [mention(1, "nota", "perfil", "Ana Souza"), mention(2, "termo", "termo", "ANA SOUZA")],
      "perfil:ana souza",
    ],
    [
      "projeto over tag",
      [mention(1, "tag", "tag", "atlas-x"), mention(2, "nota", "projeto", "Atlas X")],
      "projeto:atlas x",
    ],
    [
      "tag over termo",
      [mention(1, "termo", "termo", "Cliente X"), mention(2, "tag", "tag", "Cliente-X")],
      "tag:cliente x",
    ],
    [
      "perfil over projeto",
      [mention(1, "nota", "projeto", "Mesa Azul"), mention(2, "nota", "perfil", "Mesa Azul")],
      "perfil:mesa azul",
    ],
  ];
  for (const [pair, rows, key] of pairs) {
    it(`C11 ${pair}: one entity, key ${key}`, () => {
      const entities = computeEntities(rows, []);
      expect(entities.map((e) => e.key)).toEqual([key]);
      expect(entities[0]).toMatchObject({ kind: key.split(":")[0], files: 2, mentions: 2 });
    });
  }
});

/** The Shannon entropy of the characters of a string without spaces, worked out here from the claim. */
function entropy(s: string): number {
  const chars = [...s.replace(/ /g, "")];
  const counts = new Map<string, number>();
  chars.forEach((c) => counts.set(c, (counts.get(c) ?? 0) + 1));
  return [...counts.values()].reduce((h, n) => h - (n / chars.length) * Math.log2(n / chars.length), 0);
}
const trigrams = (s: string) => new Set(Array.from({ length: s.length - 2 }, (_, i) => s.slice(i, i + 3)));

describe("C12 the entropy gate, each edge alone", () => {
  /** The same 32 values for both names: an estimated Jaccard of 1.0, so the gate alone decides. */
  const same = (norms: string[]) => (norm: string) =>
    norms.includes(norm) ? Uint32Array.from({ length: 32 }, (_, i) => i + 1) : nameSignature(norm);
  const tags = (a: string, b: string) => [mention(1, "tag", "tag", a), mention(2, "tag", "tag", b)];

  it("C12 a norm of 5 characters without spaces never merges, with a partner at Jaccard 1.0", () => {
    const [a, b] = ["abcde", "fghijk"];
    expect(entropy(a)).toBeGreaterThanOrEqual(2);
    expect(entropy(b)).toBeGreaterThanOrEqual(2);
    expect(
      computeEntities(tags(a, b), [], { signature: same([a, b]) })
        .map((e) => e.key)
        .sort(),
    ).toEqual(["tag:abcde", "tag:fghijk"]);
  });

  it("C12 a norm of 6 characters merges, with the same partner", () => {
    const [a, b] = ["abcdef", "fghijk"];
    expect(entropy(a)).toBeGreaterThanOrEqual(2);
    expect(computeEntities(tags(a, b), [], { signature: same([a, b]) })).toHaveLength(1);
  });

  it("C12 a norm of entropy 1.99 bits never merges, with a partner of the same 3-grams (Jaccard 1.0)", () => {
    const [a, b] = ["abcdabcdabcdabcdabcda", "abcdabcdabcd"];
    expect(entropy(a)).toBeCloseTo(1.995, 3);
    expect(entropy(a)).toBeLessThan(2);
    expect(entropy(b)).toBe(2);
    expect(trigrams(a)).toEqual(trigrams(b));
    expect(
      computeEntities(tags(a, b), [])
        .map((e) => e.key)
        .sort(),
    ).toEqual([`tag:${b}`, `tag:${a}`].sort());
  });

  it("C12 a norm of entropy 2.0 bits merges, with the same partner", () => {
    const [a, b] = ["abcdabcd", "abcdabcdabcd"];
    expect(entropy(a)).toBe(2);
    expect(trigrams(a)).toEqual(trigrams(b));
    expect(computeEntities(tags(a, b), [])).toHaveLength(1);
  });
});

describe("C143 the entropy gate counts characters without spaces", () => {
  const same = (norms: string[]) => (norm: string) =>
    norms.includes(norm) ? Uint32Array.from({ length: 32 }, (_, i) => i + 1) : nameSignature(norm);
  const tags = (a: string, b: string) => [mention(1, "tag", "tag", a), mention(2, "tag", "tag", b)];

  it("C143 ab cd e (7 characters, 5 without spaces) never merges, with a partner at Jaccard 1.0", () => {
    const [a, b] = ["ab cd e", "fghijk"];
    expect(a).toHaveLength(7);
    expect(a.replace(/ /g, "")).toHaveLength(5);
    expect(entropy(a)).toBeGreaterThanOrEqual(2);
    expect(passesGate(a)).toBe(false);
    expect(
      computeEntities(tags(a, b), [], { signature: same([a, b]) })
        .map((e) => e.key)
        .sort(),
    ).toEqual([`tag:${a}`, `tag:${b}`].sort());
  });

  it("C143 ab cd ef (8 characters, 6 without spaces) may merge, with the same partner", () => {
    const [a, b] = ["ab cd ef", "fghijk"];
    expect(a).toHaveLength(8);
    expect(a.replace(/ /g, "")).toHaveLength(6);
    expect(passesGate(a)).toBe(true);
    expect(computeEntities(tags(a, b), [], { signature: same([a, b]) })).toHaveLength(1);
  });

  it("C143 the entropy of aa aa aa is that of aaaaaa (0 bits), not of the text with its spaces; aa bb cc d is 1.95 bits and does not pass", () => {
    expect(normEntropy("aa aa aa")).toBe(0);
    expect(normEntropy("aa bb cc d")).toBeCloseTo(entropy("aabbccd"), 10);
    expect(normEntropy("aa bb cc d")).toBeLessThan(2);
    expect(passesGate("aa bb cc d")).toBe(false);
    // with 2.0 bits over 8 characters without spaces it does
    expect(normEntropy("aa bb cc dd")).toBe(2);
    expect(passesGate("aa bb cc dd")).toBe(true);
  });
});

/** Two signatures of `length` values that share band 0 and differ in `differ` of the last positions. */
function pairOf(length: number, differ: number): [Uint32Array, Uint32Array] {
  const a = Uint32Array.from({ length }, (_, i) => i + 1);
  const b = Uint32Array.from(a);
  for (let i = length - differ; i < length; i++) b[i] = 1_000_000 + i;
  return [a, b];
}
const fixed = (table: Record<string, Uint32Array>) => (norm: string) => table[norm] ?? nameSignature(norm);
const TWO = ["projeto atlantico", "projeto atlantica"] as const;
const twoTags = () => [mention(1, "tag", "tag", TWO[0]), mention(2, "tag", "tag", TWO[1])];
const withSimilarity = (differ: number, length = 100) => {
  const [a, b] = pairOf(length, differ);
  return computeEntities(twoTags(), [], { signature: fixed({ [TWO[0]]: a, [TWO[1]]: b }) });
};

describe("C13 MinHash over the names' 3-grams", () => {
  it("C13 the signature has 32 values, the minhash-v1 hash of the character 3-grams, the same in two processes of another LANG and TZ", () => {
    const norm = "banco central";
    const sig = nameSignature(norm);
    expect(sig).toHaveLength(32);
    expect(Array.from(nameSignature(norm))).toEqual(Array.from(sig));
    const url = pathToFileURL(path.resolve(import.meta.dirname, "../core/src/memory/minhash.ts")).href;
    const grams = [...trigrams(norm)];
    const code = `import(${JSON.stringify(url)}).then((m) => process.stdout.write(JSON.stringify(Array.from(m.minhashMins(${JSON.stringify(grams)}, 32)))))`;
    const child = (env: Record<string, string>) =>
      JSON.parse(
        execFileSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], {
          env: { ...process.env, ...env },
          encoding: "utf8",
        }),
      ) as number[];
    const tr = child({ LANG: "tr_TR.UTF-8", LC_ALL: "tr_TR.UTF-8", TZ: "Asia/Tokyo" });
    const us = child({ LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", TZ: "America/Los_Angeles" });
    expect(tr).toEqual(us);
    expect(tr).toEqual(Array.from(sig));
  });

  it("C13 two norms at estimated Jaccard 0.9 merge", () => {
    expect(withSimilarity(10)).toHaveLength(1);
  });

  it("C13 two norms at 0.89 do not", () => {
    expect(withSimilarity(11)).toHaveLength(2);
  });

  it("C13 two norms in no common band are never compared", () => {
    // 400 values: the first 32 (the 8 bands of 4) all differ, the other 368 agree: 0.92 if they were compared.
    const a = Uint32Array.from({ length: 400 }, (_, i) => i + 1);
    const b = Uint32Array.from(a);
    for (let i = 0; i < 32; i++) b[i] = 1_000_000 + i;
    expect(
      nameCandidates([
        { norm: TWO[0], sig: a },
        { norm: TWO[1], sig: b },
      ]),
    ).toEqual([]);
    const entities = computeEntities(twoTags(), [], { signature: fixed({ [TWO[0]]: a, [TWO[1]]: b }) });
    expect(entities).toHaveLength(2);
    expect(entities.flatMap((e) => e.duplicates)).toEqual([]);
  });
});

describe("C14 maybe the same", () => {
  const dupes = (differ: number) =>
    withSimilarity(differ).map((e) => ({
      key: e.key,
      duplicates: e.duplicates.map((d) => [d.key, d.similarity]),
    }));
  it("C14 0.7 lists each in the other's duplicates with similarity 0.7", () => {
    expect(dupes(30)).toEqual([
      { key: `tag:${TWO[1]}`, duplicates: [[`tag:${TWO[0]}`, 0.7]] },
      { key: `tag:${TWO[0]}`, duplicates: [[`tag:${TWO[1]}`, 0.7]] },
    ]);
  });
  it("C14 0.69 lists nothing", () => {
    expect(dupes(31).flatMap((e) => e.duplicates)).toEqual([]);
    expect(dupes(31)).toHaveLength(2);
  });
  it("C14 0.89 lists", () => {
    expect(dupes(11)).toEqual([
      { key: `tag:${TWO[1]}`, duplicates: [[`tag:${TWO[0]}`, 0.89]] },
      { key: `tag:${TWO[0]}`, duplicates: [[`tag:${TWO[1]}`, 0.89]] },
    ]);
  });
});

describe("C15 the shown name", () => {
  it("C15 with a nota mention, its name", () => {
    const rows = [
      mention(1, "nota", "perfil", "Ana Souza"),
      mention(2, "termo", "termo", "ANA SOUZA"),
      mention(3, "termo", "termo", "ANA SOUZA"),
      mention(4, "termo", "termo", "ANA SOUZA"),
    ];
    expect(computeEntities(rows, []).map((e) => e.name)).toEqual(["Ana Souza"]);
  });
  it("C15 without one, the most frequent: Banco Central x3 over BANCO CENTRAL x1", () => {
    const rows = [
      mention(1, "termo", "termo", "BANCO CENTRAL"),
      mention(2, "termo", "termo", "Banco Central"),
      mention(3, "termo", "termo", "Banco Central"),
      mention(4, "termo", "termo", "Banco Central"),
    ];
    expect(computeEntities(rows, []).map((e) => [e.key, e.name])).toEqual([
      ["termo:banco central", "Banco Central"],
    ]);
  });
  it("C15 on a tie, the first alphabetically", () => {
    const rows = [
      mention(1, "termo", "termo", "Zulu Beta"),
      mention(2, "termo", "termo", "Zulu Beta"),
      mention(3, "termo", "termo", "Alfa Beta"),
      mention(4, "termo", "termo", "Alfa Beta"),
    ];
    const merged = computeEntities(rows, [correction(1, "merge", "zulu beta", "alfa beta")]);
    expect(merged.map((e) => [e.key, e.name, e.aliases])).toEqual([
      ["termo:alfa beta", "Alfa Beta", ["Zulu Beta"]],
    ]);
  });
});

describe("C16 the term threshold", () => {
  it("C16 a term in exactly 1 file is not an entity; in 2 files it is; over the 1 of the 2 an audience sees, it is not", () => {
    const one = [
      mention(1, "termo", "termo", "Banco Central"),
      mention(1, "termo", "termo", "Banco Central"),
    ];
    expect(computeEntities(one, [])).toEqual([]);
    const two = [...one, mention(2, "termo", "termo", "Banco Central")];
    expect(computeEntities(two, []).map((e) => [e.key, e.files])).toEqual([["termo:banco central", 2]]);
    const seen = (allowed: number) => two.filter((r) => r.srcId === allowed);
    expect(computeEntities(seen(2), [])).toEqual([]);
  });
});

describe("C19 a hub", () => {
  const spread = (files: number) =>
    computeEntities(
      Array.from({ length: files }, (_, i) => mention(i + 1, "tag", "tag", "geral")),
      [],
    )[0]!;
  it("C19 mentions in 51 files: listed with files 51 and hub true", () => {
    expect(spread(51)).toMatchObject({ key: "tag:geral", files: 51, hub: true });
  });
  it("C19 in 50 files: hub false", () => {
    expect(spread(50)).toMatchObject({ key: "tag:geral", files: 50, hub: false });
  });
  it("C19 a hub carries no co-mention edge", () => {
    const hub = spread(51);
    expect(coMentionEdges([hub])).toEqual([]);
    expect(coMentionEdges([spread(50)])).toHaveLength((50 * 49) / 2);
  });
});

describe("C20 the cache", () => {
  let w: NotesViewWorld;
  beforeAll(async () => {
    w = await notesViewWorld("mordomo-entidades-cache-");
    const root = w.indexedRoot("cache");
    w.put(path.join(root, "a.md"), "---\ntags: [cliente-x]\n---\nReunião com Banco Central.\n");
    w.put(path.join(root, "b.md"), "Visita ao Banco Central.\n");
    await w.index();
  });
  afterAll(async () => {
    await w.close();
  });

  it("C20 two reads compute once; a finished pass and a new correction each make the next read compute again; one view per audience", async () => {
    const reader = w.ctx.entities;
    reader.invalidate();
    const compute = vi.spyOn(reader, "compute");
    try {
      const all = () => true;
      reader.read("owner", all);
      reader.read("owner", all);
      expect(compute).toHaveBeenCalledTimes(1);

      // an owner's view does not serve a device
      reader.read("devices", all);
      expect(compute).toHaveBeenCalledTimes(2);
      reader.read("devices", all);
      expect(compute).toHaveBeenCalledTimes(2);

      await w.index();
      reader.read("owner", all);
      expect(compute).toHaveBeenCalledTimes(3);
      reader.read("owner", all);
      expect(compute).toHaveBeenCalledTimes(3);

      const res = await w.call("POST", "/api/memory/entities/corrections", {
        action: "rename",
        key: "tag:cliente x",
        name: "Cliente X",
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const before = compute.mock.calls.length;
      const view = reader.read("owner", all);
      expect(compute).toHaveBeenCalledTimes(before + 1);
      expect(view.byKey.get("tag:cliente x")?.name).toBe("Cliente X");
      reader.read("owner", all);
      expect(compute).toHaveBeenCalledTimes(before + 1);
    } finally {
      compute.mockRestore();
    }
  });
});

describe("C133 the nome rows of an add that is not active are ignored at read", () => {
  const add = (id: number, kind: string, aliases: string[] = []) =>
    correction(id, "add", "bruno lima", JSON.stringify({ kind, aliases }), "Bruno Lima");
  const nome = (src: number, kind: MentionRow["kind"], name: string) => mention(src, "nome", kind, name);
  const keys = (rows: MentionRow[], corrections: CorrectionRow[]) =>
    computeEntities(rows, corrections).map((e) => e.key);

  it("C133 an add that is active lists the entity from its nome rows", () => {
    const rows = [nome(1, "perfil", "Bruno Lima"), nome(2, "perfil", "Bruno")];
    expect(keys(rows, [add(1, "perfil", ["Bruno"])])).toEqual(["perfil:bruno lima"]);
  });

  it("C133 the same rows with the add undone list no entity, and none of the rows is read", () => {
    const rows = [nome(1, "perfil", "Bruno Lima"), nome(2, "perfil", "Bruno")];
    const undone = [{ ...add(1, "perfil", ["Bruno"]), undoneAt: 9 }];
    expect(keys(rows, undone)).toEqual([]);
    expect(liveMentions(rows, undone)).toEqual([]);
    expect(keys(rows, [])).toEqual([]);
  });

  it("C133 an entity with a nota row stays listed with only that row once the add is undone", () => {
    const rows = [
      mention(3, "nota", "perfil", "Bruno"),
      nome(1, "perfil", "Bruno Lima"),
      nome(2, "perfil", "Bruno"),
    ];
    const live = computeEntities(rows, [add(1, "perfil", ["Bruno"])]);
    expect(live.map((e) => [e.key, e.mentions, e.files])).toEqual([["perfil:bruno", 3, 3]]);
    const undone = computeEntities(rows, [{ ...add(1, "perfil", ["Bruno"]), undoneAt: 9 }]);
    expect(undone.map((e) => [e.key, e.mentions, e.files])).toEqual([["perfil:bruno", 1, 1]]);
  });

  it("C133 a nome row stands for an active add of its own kind only: undone as perfil and accepted as projeto, the perfil rows are ignored", () => {
    const rows = [nome(1, "perfil", "Bruno Lima"), nome(2, "perfil", "Bruno")];
    const corrections = [{ ...add(1, "perfil", ["Bruno"]), undoneAt: 9 }, add(2, "projeto", ["Bruno"])];
    expect(liveMentions(rows, corrections)).toEqual([]);
    expect(
      computeEntities(rows, corrections, { owner: true }).map((e) => [e.key, e.kind, e.mentions]),
    ).toEqual([["projeto:bruno lima", "projeto", 0]]);
  });
});

describe("C134 an entity's detail names only the norms the audience sees", () => {
  let world: NotesViewWorld;
  beforeAll(async () => {
    world = await notesViewWorld("mordomo-entidades-detail-");
  });
  afterAll(async () => {
    await world.close();
  });

  /** The view of an audience that reads `rows` (the corrections are the owner's, whoever reads). */
  const viewOf = (rows: MentionRow[], corrections: CorrectionRow[]): EntityView => {
    const entities = computeEntities(rows, corrections);
    const byNorm = new Map<string, (typeof entities)[number]>();
    for (const e of entities) for (const n of e.norms) byNorm.set(n, e);
    return { rows, corrections, entities, byKey: new Map(entities.map((e) => [e.key, e])), byNorm };
  };
  const open = [mention(1, "nota", "perfil", "Ana Souza")];
  const hiddenOnly = [
    mention(2, "termo", "termo", "Projeto Sigilo"),
    mention(3, "termo", "termo", "Projeto Sigilo"),
    mention(4, "nota", "perfil", "Ana Souzas"),
  ];
  const merge = correction(1, "merge", "ana souza", "projeto sigilo");

  it("C134 the owner's detail lists both names of a merge and the near-duplicate; the audience that reads only the open file lists ana souza and no duplicate", () => {
    const owner = entityDetail(world.ctx.db, viewOf([...open, ...hiddenOnly], [merge]), "perfil:ana souza");
    expect(owner?.corrections.map((c) => c.names)).toEqual([["ana souza", "projeto sigilo"]]);
    expect(owner?.duplicates.map((d) => d.key)).toEqual(["perfil:ana souzas"]);

    const seen = entityDetail(world.ctx.db, viewOf(open, [merge]), "perfil:ana souza");
    expect(seen?.corrections).toEqual([
      { id: 1, action: "merge", names: ["ana souza"], createdAt: 1, undoneAt: null },
    ]);
    expect(seen?.duplicates).toEqual([]);
    expect(JSON.stringify(seen)).not.toMatch(/sigilo|souzas/i);
  });

  it("C134 a correction whose every name is hidden is not listed; one whose names are all visible keeps both", () => {
    const view = viewOf(
      [...open, mention(5, "tag", "tag", "cliente x"), mention(6, "tag", "tag", "cliente y")],
      [
        merge,
        correction(2, "rename", "projeto sigilo", null, "Outro nome"),
        correction(3, "separate", "ana souza", "cliente x"),
      ],
    );
    const seen = entityDetail(world.ctx.db, view, "perfil:ana souza");
    expect(seen?.corrections.map((c) => [c.id, c.action, c.names])).toEqual([
      [1, "merge", ["ana souza"]],
      [3, "separate", ["ana souza", "cliente x"]],
    ]);
  });

  it("C146 a search matches the norms the audience's entities show: the canonical norm and the aliases, never a norm only a hidden file holds", () => {
    const owner = viewOf([...open, ...hiddenOnly], [merge]);
    // for the owner the merged term is an alias of the entity, so it is found
    expect(listEntities(owner, { q: "projeto sigilo" }).items.map((e) => e.key)).toEqual([
      "perfil:ana souza",
    ]);

    const seen = viewOf(open, [merge]);
    // the hidden name is in the entity's norms, and that is all it is
    expect(seen.entities[0]!.norms).toEqual(["ana souza", "projeto sigilo"]);
    expect(listEntities(seen, { q: "projeto sigilo" })).toEqual({ items: [], total: 0 });
    expect(listEntities(seen, { q: "sigilo" })).toEqual({ items: [], total: 0 });
    expect(listEntities(seen, { q: "proj" })).toEqual({ items: [], total: 0 });
    expect(listEntities(seen, { q: "ana" }).items.map((e) => e.key)).toEqual(["perfil:ana souza"]);
    expect(listEntities(seen, { q: "souza" }).total).toBe(1);
    // an alias the audience sees is matched
    const aliased = viewOf(
      [...open, mention(5, "nota", "perfil", "Aninha")],
      [merge, correction(2, "merge", "ana souza", "aninha")],
    );
    expect(listEntities(aliased, { q: "aninha" }).total).toBe(1);
    expect(listEntities(aliased, { q: "projeto sigilo" }).total).toBe(0);
  });
});

describe("C139 the corrections at their own layer, one case per row", () => {
  const at = (c: CorrectionRow, createdAt: number): CorrectionRow => ({ ...c, createdAt });
  const tag = (src: number, name: string) => mention(src, "tag", "tag", name);
  const summary = (rows: MentionRow[], corrections: CorrectionRow[], options = {}) =>
    computeEntities(rows, corrections, options).map((e) => ({
      key: e.key,
      kind: e.kind,
      name: e.name,
      aliases: e.aliases,
      files: e.files,
      mentions: e.mentions,
      duplicates: e.duplicates.map((d) => d.key),
    }));
  const joined = [tag(1, "projeto atlas"), tag(2, "projeto zeus")];

  it("C139 merge joins two names that no rule joins: one entity, both names, both files", () => {
    expect(summary(joined, [])).toHaveLength(2);
    expect(summary(joined, [correction(1, "merge", "projeto atlas", "projeto zeus")])).toEqual([
      {
        key: "tag:projeto atlas",
        kind: "tag",
        name: "projeto atlas",
        aliases: ["projeto zeus"],
        files: 2,
        mentions: 2,
        duplicates: [],
      },
    ]);
  });

  it("C139 separate keeps two names apart that MinHash would join (Jaccard 0.95)", () => {
    const [a, b] = pairOf(100, 5);
    const signature = fixed({ [TWO[0]]: a, [TWO[1]]: b });
    expect(computeEntities(twoTags(), [], { signature })).toHaveLength(1);
    const kept = summary(twoTags(), [correction(1, "separate", TWO[0], TWO[1])], { signature });
    expect(kept.map((e) => [e.key, e.files])).toEqual([
      [`tag:${TWO[1]}`, 1],
      [`tag:${TWO[0]}`, 1],
    ]);
  });

  it("C139 separate never separates equal norms: two mentions of one norm stay one entity", () => {
    const rows = [tag(1, "Projeto Atlas"), tag(2, "projeto-atlas")];
    expect(
      summary(rows, [correction(1, "separate", "projeto atlas", "projeto atlas")]).map((e) => [
        e.key,
        e.files,
      ]),
    ).toEqual([["tag:projeto atlas", 2]]);
  });

  it("C139 ignore drops the entity and leaves the rows of the others", () => {
    const rows = [...joined, tag(3, "projeto zeus")];
    expect(summary(rows, [correction(1, "ignore", "projeto zeus")]).map((e) => e.key)).toEqual([
      "tag:projeto atlas",
    ]);
    // the mentions stay: the same rows with the ignore undone list it again
    expect(
      summary(rows, [{ ...correction(1, "ignore", "projeto zeus"), undoneAt: 5 }]).map((e) => e.key),
    ).toEqual(["tag:projeto zeus", "tag:projeto atlas"]);
  });

  it("C139 rename shows another name and keeps the key", () => {
    expect(
      summary(joined, [correction(1, "rename", "projeto atlas", null, "Atlas Novo")]).map((e) => [
        e.key,
        e.name,
      ]),
    ).toEqual([
      ["tag:projeto atlas", "Atlas Novo"],
      ["tag:projeto zeus", "projeto zeus"],
    ]);
  });

  it("C139 add lists an entity with its kind and aliases, with no mention in the rows", () => {
    const add = correction(
      1,
      "add",
      "bruno lima",
      JSON.stringify({ kind: "projeto", aliases: ["Bruno", "B. Lima"] }),
      "Bruno Lima",
    );
    expect(
      computeEntities([], [add], { owner: true }).map((e) => [e.key, e.kind, e.name, e.aliases, e.files]),
    ).toEqual([["projeto:bruno lima", "projeto", "Bruno Lima", ["B. Lima", "Bruno"], 0]]);
  });

  it("C139 reject changes no entity", () => {
    expect(summary(joined, [correction(1, "reject", "projeto atlas")])).toEqual(summary(joined, []));
  });

  it("C139 an undone correction of each kind is not applied", () => {
    const add = correction(
      1,
      "add",
      "bruno lima",
      JSON.stringify({ kind: "perfil", aliases: [] }),
      "Bruno Lima",
    );
    const all: CorrectionRow[] = [
      correction(2, "merge", "projeto atlas", "projeto zeus"),
      correction(3, "separate", "projeto atlas", "projeto zeus"),
      correction(4, "ignore", "projeto atlas"),
      correction(5, "rename", "projeto atlas", null, "Outro"),
      add,
      correction(6, "reject", "projeto zeus"),
    ];
    expect(new Set(all.map((c) => c.action))).toEqual(
      new Set(["merge", "separate", "ignore", "rename", "add", "reject"]),
    );
    for (const c of all) {
      expect(summary(joined, [{ ...c, undoneAt: 9 }]), c.action).toEqual(summary(joined, []));
    }
  });

  it("C139 the corrections apply in created_at order, then id: the later rename of a merged entity names it, whatever the ids", () => {
    const merge = correction(1, "merge", "projeto atlas", "projeto zeus");
    const rename = (id: number, norm: string, name: string, createdAt: number) =>
      at(correction(id, "rename", norm, null, name), createdAt);
    const nameOf = (corrections: CorrectionRow[]) => summary(joined, corrections).map((e) => e.name);
    expect(
      nameOf([at(merge, 1), rename(2, "projeto atlas", "Nome A", 2), rename(3, "projeto zeus", "Nome Z", 3)]),
    ).toEqual(["Nome Z"]);
    // the ids say A last, the created_at says Z last
    expect(
      nameOf([at(merge, 1), rename(9, "projeto atlas", "Nome A", 2), rename(3, "projeto zeus", "Nome Z", 3)]),
    ).toEqual(["Nome Z"]);
    expect(
      nameOf([at(merge, 1), rename(2, "projeto atlas", "Nome A", 3), rename(3, "projeto zeus", "Nome Z", 2)]),
    ).toEqual(["Nome A"]);
    // the same created_at: the id
    expect(
      nameOf([at(merge, 1), rename(2, "projeto atlas", "Nome A", 5), rename(3, "projeto zeus", "Nome Z", 5)]),
    ).toEqual(["Nome Z"]);
    expect(
      activeCorrections([rename(7, "a", "x", 2), rename(4, "a", "y", 2), rename(9, "a", "z", 1)]).map(
        (c) => c.id,
      ),
    ).toEqual([9, 4, 7]);
  });

  it("C139 a merge overrides the gate and MinHash: 2 characters and names with no 3-gram in common join", () => {
    const rows = [tag(1, "ab"), tag(2, "cd")];
    expect(passesGate("ab")).toBe(false);
    expect(summary(rows, [])).toHaveLength(2);
    expect(
      summary(rows, [correction(1, "merge", "ab", "cd")]).map((e) => [e.files, e.aliases.length]),
    ).toEqual([[2, 1]]);
    const [a, b] = pairOf(100, 90);
    const signature = fixed({ [TWO[0]]: a, [TWO[1]]: b });
    expect(computeEntities(twoTags(), [], { signature })).toHaveLength(2);
    expect(computeEntities(twoTags(), [correction(1, "merge", TWO[0], TWO[1])], { signature })).toHaveLength(
      1,
    );
  });

  it("C139 a separate overrides MinHash only: the same pair merged by the owner is one entity again", () => {
    const [a, b] = pairOf(100, 5);
    const signature = fixed({ [TWO[0]]: a, [TWO[1]]: b });
    const both = [correction(1, "separate", TWO[0], TWO[1]), correction(2, "merge", TWO[0], TWO[1])];
    expect(computeEntities(twoTags(), both, { signature })).toHaveLength(1);
  });
});

describe("C147 an add is listed to an audience only through mentions it reads", () => {
  const add = (aliases: string[] = ["Sigilo X"]) =>
    correction(1, "add", "projeto sigilo", JSON.stringify({ kind: "projeto", aliases }), "Projeto Sigilo");
  const nome = (src: number, name: string) => mention(src, "nome", "projeto", name);
  const reads = {};

  it("C147 the owner lists an add with no mention (files 0, its aliases); an audience's rows with none drop it", () => {
    const owner = computeEntities([], [add()], { owner: true });
    expect(owner.map((e) => [e.key, e.files, e.aliases])).toEqual([
      ["projeto:projeto sigilo", 0, ["Sigilo X"]],
    ]);
    expect(computeEntities([], [add()], reads)).toEqual([]);
    // the rows of other names change nothing
    expect(computeEntities([mention(5, "tag", "tag", "aberta")], [add()], reads).map((e) => e.key)).toEqual([
      "tag:aberta",
    ]);
  });

  it("C147 an audience that reads a mention of the name lists the entity, with the aliases it reads and no other", () => {
    const seen = computeEntities([nome(2, "Projeto Sigilo")], [add()], reads);
    expect(seen.map((e) => [e.key, e.files, e.aliases])).toEqual([["projeto:projeto sigilo", 1, []]]);
    const both = computeEntities([nome(2, "Projeto Sigilo"), nome(3, "Sigilo X")], [add()], reads);
    expect(both.map((e) => [e.files, e.aliases])).toEqual([[2, ["Sigilo X"]]]);
  });

  it("C147 an add no mention backs does not rename or retype a visible entity the owner merged it into", () => {
    const rows = [mention(1, "tag", "tag", "aberta")];
    const merged = [add(), correction(2, "merge", "aberta", "projeto sigilo")];
    const owner = computeEntities(rows, merged, { owner: true });
    expect(owner.map((e) => [e.key, e.kind, e.name])).toEqual([
      ["projeto:projeto sigilo", "projeto", "Projeto Sigilo"],
    ]);
    const seen = computeEntities(rows, merged, reads);
    expect(seen.map((e) => [e.key, e.kind, e.name, e.aliases])).toEqual([
      ["tag:aberta", "tag", "aberta", []],
    ]);
    expect(JSON.stringify(seen.map((e) => [e.name, e.aliases]))).not.toMatch(/sigilo/i);
  });
});

describe("C148 the corrections' writer at its own layer, one case per row", () => {
  let world: NotesViewWorld;
  beforeAll(async () => {
    world = await notesViewWorld("mordomo-entidades-writer-");
  });
  afterAll(async () => {
    await world.close();
  });
  beforeEach(() => {
    world.ctx.db.prepare("DELETE FROM entity_overrides").run();
  });

  const rows = () => [
    mention(1, "tag", "tag", "projeto atlas"),
    mention(2, "tag", "tag", "projeto zeus"),
    mention(3, "tag", "tag", "cliente x"),
  ];
  /** The owner's view as the reader builds it, over the corrections stored now. */
  const view = (): EntityView => {
    const corrections = readCorrections(world.ctx.db);
    const entities = computeEntities(rows(), corrections);
    const byNorm = new Map<string, (typeof entities)[number]>();
    for (const e of entities) for (const n of e.norms) byNorm.set(n, e);
    return { rows: rows(), corrections, entities, byKey: new Map(entities.map((e) => [e.key, e])), byNorm };
  };
  const NOW = 1_000;
  const write = (
    input: Parameters<typeof writeCorrection>[2],
    suggestion?: (id: string) => SuggestionChoice | null,
  ) => writeCorrection(world.ctx.db, view(), input, NOW, suggestion);
  const reason = (fn: () => unknown): string | null => {
    try {
      fn();
      return null;
    } catch (err) {
      if (!(err instanceof CorrectionError)) throw err;
      return err.reason;
    }
  };
  const ATLAS = "tag:projeto atlas";
  const ZEUS = "tag:projeto zeus";

  it("C148 merge of a pair with an active separate is correction_conflict; with the separate undone it is written", () => {
    const separate = write({ action: "separate", key: ATLAS, other: ZEUS });
    expect(reason(() => write({ action: "merge", key: ATLAS, other: ZEUS }))).toBe("correction_conflict");
    world.ctx.db.prepare("UPDATE entity_overrides SET undone_at = 5 WHERE id = ?").run(separate.id);
    expect(write({ action: "merge", key: ATLAS, other: ZEUS })).toMatchObject({
      action: "merge",
      a: "projeto atlas",
      b: "projeto zeus",
    });
  });

  it("C148 separate of a pair with an active merge is correction_conflict", () => {
    write({ action: "merge", key: ATLAS, other: ZEUS });
    // the pair is one entity now: the two keys name it, so the opposite is found by the stored norms
    expect(reason(() => write({ action: "separate", key: ATLAS, other: ZEUS }))).toBe("correction_conflict");
  });

  it("C148 separate of one norm is validation, and nothing is written", () => {
    expect(reason(() => write({ action: "separate", key: ATLAS, other: ATLAS }))).toBe("validation");
    expect(readCorrections(world.ctx.db)).toEqual([]);
  });

  it("C148 1 999 active corrections accept the next, 2 000 refuse it with too_many_corrections; undone ones are not counted", () => {
    const insert = world.ctx.db.prepare(
      "INSERT INTO entity_overrides (action, a, b, name, created_at, undone_at) VALUES ('ignore', ?, NULL, NULL, 1, ?)",
    );
    for (let i = 0; i < 1999; i++) insert.run(`nome ${i}`, null);
    // plenty of undone ones beside them
    for (let i = 0; i < 50; i++) insert.run(`velho ${i}`, 9);
    expect(write({ action: "ignore", key: ATLAS })).toMatchObject({ action: "ignore" });
    expect(readCorrections(world.ctx.db).filter((c) => c.undoneAt === null)).toHaveLength(2000);
    expect(reason(() => write({ action: "ignore", key: ZEUS }))).toBe("too_many_corrections");
  });

  it("C148 undo of an unknown id is not_found; of an undone one correction_conflict; of an active one writes undone_at", () => {
    expect(reason(() => write({ action: "undo", id: 999 }))).toBe("not_found");
    const done = write({ action: "ignore", key: ATLAS });
    expect(write({ action: "undo", id: done.id })).toMatchObject({ id: done.id, undoneAt: NOW });
    expect(reason(() => write({ action: "undo", id: done.id }))).toBe("correction_conflict");
  });

  const choice = (over: Partial<SuggestionChoice> = {}): SuggestionChoice => ({
    kind: "perfil",
    name: "Bruno Lima",
    norm: "bruno lima",
    aliases: ["Bruno"],
    ...over,
  });

  it("C148 accept and reject of a suggestion no longer pending are correction_conflict, each", () => {
    // the norm is an entity's already
    const taken = choice({ name: "Projeto Atlas", norm: "projeto atlas" });
    expect(reason(() => write({ action: "accept", suggestion: "s:0" }, () => taken))).toBe(
      "correction_conflict",
    );
    expect(reason(() => write({ action: "reject", suggestion: "s:0" }, () => taken))).toBe(
      "correction_conflict",
    );
    // the norm was rejected
    write({ action: "reject", suggestion: "s:1" }, () => choice());
    expect(reason(() => write({ action: "accept", suggestion: "s:1" }, () => choice()))).toBe(
      "correction_conflict",
    );
    expect(reason(() => write({ action: "reject", suggestion: "s:1" }, () => choice()))).toBe(
      "correction_conflict",
    );
    // and the suggestion that is no suggestion
    expect(reason(() => write({ action: "accept", suggestion: "s:9" }, () => null))).toBe("not_found");
  });

  it("C148 accept without mergeWith stores an add: the norm in a, the name, and the kind and aliases as JSON in b", () => {
    const row = write({ action: "accept", suggestion: "s:0" }, () => choice());
    expect(row).toMatchObject({ action: "add", a: "bruno lima", name: "Bruno Lima" });
    expect(JSON.parse(row.b!)).toEqual({ kind: "perfil", aliases: ["Bruno"] });
    expect(readCorrections(world.ctx.db).map((c) => [c.action, c.a, c.b, c.name])).toEqual([
      ["add", "bruno lima", '{"kind":"perfil","aliases":["Bruno"]}', "Bruno Lima"],
    ]);
  });

  it("C148 accept with mergeWith stores a merge of the target's canonical norm and the suggestion's norm", () => {
    const row = write({ action: "accept", suggestion: "s:0" }, () =>
      choice({ name: "Projeto Zeuz", norm: "projeto zeuz", mergeWith: ATLAS }),
    );
    expect(row).toMatchObject({ action: "merge", a: "projeto atlas", b: "projeto zeuz", name: null });
  });

  it("C151 accept of a suggestion with mergeWith against an active separate of the same pair is correction_conflict; with the separate undone it is written", () => {
    world.ctx.db
      .prepare(
        "INSERT INTO entity_overrides (action, a, b, name, created_at) VALUES ('separate', ?, ?, NULL, 1)",
      )
      .run("projeto atlas", "projeto zeuz");
    const suggestion = (): SuggestionChoice => ({
      kind: "projeto",
      name: "Projeto Zeuz",
      norm: "projeto zeuz",
      aliases: [],
      mergeWith: ATLAS,
    });
    expect(reason(() => write({ action: "accept", suggestion: "s:0" }, suggestion))).toBe(
      "correction_conflict",
    );
    world.ctx.db.prepare("UPDATE entity_overrides SET undone_at = 5").run();
    expect(write({ action: "accept", suggestion: "s:0" }, suggestion)).toMatchObject({
      action: "merge",
      a: "projeto atlas",
      b: "projeto zeuz",
    });
  });

  it("C151 merge of two names that already read as one entity is validation, and nothing more is written", () => {
    write({ action: "merge", key: ATLAS, other: ZEUS });
    expect(reason(() => write({ action: "merge", key: ATLAS, other: ZEUS }))).toBe("validation");
    expect(reason(() => write({ action: "merge", key: ZEUS, other: ATLAS }))).toBe("validation");
    expect(readCorrections(world.ctx.db)).toHaveLength(1);
  });

  it("C151 rename with a blank name, and with only spaces, is validation", () => {
    expect(reason(() => write({ action: "rename", key: ATLAS, name: "" }))).toBe("validation");
    expect(reason(() => write({ action: "rename", key: ATLAS, name: "   " }))).toBe("validation");
    expect(reason(() => write({ action: "rename", key: ATLAS }))).toBe("validation");
    expect(readCorrections(world.ctx.db)).toEqual([]);
  });

  it("C151 rename with a name is written trimmed: the shown name changes and the key does not", () => {
    const row = write({ action: "rename", key: ATLAS, name: "  Atlas Novo  " });
    expect(row).toMatchObject({ action: "rename", a: "projeto atlas", name: "Atlas Novo" });
    const after = view();
    expect(after.byKey.get(ATLAS)).toMatchObject({ key: ATLAS, name: "Atlas Novo" });
    expect(after.entities.map((e) => e.key).sort()).toEqual(["tag:cliente x", ATLAS, ZEUS].sort());
  });

  it("C151 an unknown key is not_found, and so is an unknown other, one case each", () => {
    for (const action of ["merge", "separate", "rename", "ignore"] as const)
      expect(
        reason(() => write({ action, key: "tag:nao existe", other: ZEUS, name: "x" })),
        `key of ${action}`,
      ).toBe("not_found");
    for (const action of ["merge", "separate"] as const)
      expect(
        reason(() => write({ action, key: ATLAS, other: "tag:nao existe" })),
        `other of ${action}`,
      ).toBe("not_found");
    expect(readCorrections(world.ctx.db)).toEqual([]);
  });

  it("C155 undo with no id, accept with no suggestion, reject with no suggestion, merge with no key and merge with no other: each is validation, and nothing is written", () => {
    const cases: Array<[string, Parameters<typeof writeCorrection>[2]]> = [
      ["undo with no id", { action: "undo" }],
      ["accept with no suggestion", { action: "accept" }],
      ["reject with no suggestion", { action: "reject" }],
      ["merge with no key", { action: "merge", other: ZEUS }],
      ["merge with no other", { action: "merge", key: ATLAS }],
    ];
    for (const [what, input] of cases)
      expect(
        reason(() => write(input, () => null)),
        what,
      ).toBe("validation");
    expect(readCorrections(world.ctx.db)).toEqual([]);
  });
});

describe("C150 an add read only through its alias is built from the alias as written", () => {
  const add = correction(
    1,
    "add",
    "projeto sigilo",
    JSON.stringify({ kind: "projeto", aliases: ["Sigilo X"] }),
    "Projeto Sigilo",
  );
  const alias = mention(2, "nome", "projeto", "Sigilo X");
  const reads = {};
  const brief = (rows: MentionRow[], options = {}) =>
    computeEntities(rows, [add], options).map((e) => ({
      key: e.key,
      name: e.name,
      aliases: e.aliases,
      files: e.files,
      norms: e.norms,
    }));

  it("C150 the owner reads it under the add's name with Sigilo X as an alias, whichever rows there are", () => {
    expect(brief([alias], { owner: true })).toEqual([
      {
        key: "projeto:projeto sigilo",
        name: "Projeto Sigilo",
        aliases: ["Sigilo X"],
        files: 1,
        norms: ["projeto sigilo", "sigilo x"],
      },
    ]);
  });

  it("C150 an audience that reads only the alias reads the entity under Sigilo X: key projeto:sigilo x, no hidden name anywhere", () => {
    const seen = brief([alias], reads);
    expect(seen).toEqual([
      { key: "projeto:sigilo x", name: "Sigilo X", aliases: [], files: 1, norms: ["sigilo x"] },
    ]);
    expect(JSON.stringify(seen)).not.toMatch(/projeto sigilo/i);
  });

  it("C150 the alias as the rows write it: sigilo x in lower case is read as written", () => {
    const seen = brief([mention(2, "nome", "projeto", "sigilo x")], reads);
    expect(seen.map((e) => [e.key, e.name])).toEqual([["projeto:sigilo x", "sigilo x"]]);
  });

  it("C150 an audience that reads a mention of the add's own name reads the entity under it, with the alias it reads", () => {
    const own = mention(3, "nome", "projeto", "Projeto Sigilo");
    expect(brief([own], reads)).toEqual([
      {
        key: "projeto:projeto sigilo",
        name: "Projeto Sigilo",
        aliases: [],
        files: 1,
        norms: ["projeto sigilo"],
      },
    ]);
    expect(brief([own, alias], reads)).toEqual([
      {
        key: "projeto:projeto sigilo",
        name: "Projeto Sigilo",
        aliases: ["Sigilo X"],
        files: 2,
        norms: ["projeto sigilo", "sigilo x"],
      },
    ]);
  });

  it("C150 a visible entity the owner merged the hidden add name into keeps its own norms and shows no add row", () => {
    const merged = [add, correction(2, "merge", "aberta", "projeto sigilo")];
    const rows = [mention(1, "tag", "tag", "aberta"), alias];
    const seen = computeEntities(rows, merged, reads);
    expect(JSON.stringify(seen.map((e) => [e.key, e.name, e.aliases]))).not.toMatch(/projeto sigilo/i);
  });
});

describe("C152 a rename names an entity to a non-owner only when the audience reads the renamed name", () => {
  const reads = {};
  const rename = (id: number, norm: string, name: string) => correction(id, "rename", norm, null, name);
  const rows = [mention(1, "nota", "perfil", "Ana Souza")];
  const summary = (corrections: CorrectionRow[], options = {}) =>
    computeEntities(rows, corrections, options).map((e) => [e.key, e.name, e.aliases]);
  const hiddenRename = [
    rename(1, "projeto sigilo", "Sigilo Alpha"),
    correction(2, "merge", "ana souza", "projeto sigilo"),
  ];

  it("C152 the owner's rename of a hidden name, merged into a visible entity, names it for the owner", () => {
    const owner = computeEntities([...rows, mention(2, "tag", "tag", "projeto sigilo")], hiddenRename, {
      owner: true,
    });
    expect(owner.map((e) => [e.key, e.name, e.aliases])).toEqual([
      ["perfil:ana souza", "Sigilo Alpha", ["projeto sigilo"]],
    ]);
  });

  it("C152 an audience that reads only Ana Souza keeps the name it reads, and the text of the rename is in nothing it gets", () => {
    const seen = summary(hiddenRename, reads);
    expect(seen).toEqual([["perfil:ana souza", "Ana Souza", []]]);
    expect(JSON.stringify(seen)).not.toMatch(/sigilo/i);
  });

  it("C152 a rename of a name the audience does read applies as before, whichever side of a merge it is", () => {
    const own = [rename(1, "ana souza", "Ana S.")];
    expect(summary(own, reads)).toEqual([["perfil:ana souza", "Ana S.", []]]);
    expect(summary(own)).toEqual(summary(own, reads));
    // a rename of the merged-in name the audience reads too
    const both = computeEntities(
      [...rows, mention(2, "tag", "tag", "projeto sigilo")],
      [rename(1, "projeto sigilo", "Sigilo Alpha"), correction(2, "merge", "ana souza", "projeto sigilo")],
      reads,
    );
    expect(both.map((e) => e.name)).toEqual(["Sigilo Alpha"]);
  });

  it("C152 an earlier rename of a read name still wins over a later one of a name only hidden files hold", () => {
    const corrections = [
      rename(1, "ana souza", "Ana S."),
      rename(2, "projeto sigilo", "Sigilo Alpha"),
      correction(3, "merge", "ana souza", "projeto sigilo"),
    ];
    expect(summary(corrections, reads).map((e) => e[1])).toEqual(["Ana S."]);
  });
});

describe("C153 a link row counts for a non-owner only through a name a readable home note carries", () => {
  const link = mention(1, "link", "perfil", "Maria Secreta");
  const home = mention(2, "nota", "perfil", "Maria Secreta");
  const summary = (rows: MentionRow[], options = {}) =>
    computeEntities(rows, [], options).map((e) => [e.key, e.name, e.files]);

  it("C153 the owner reads the entity under the title the link row carries", () => {
    expect(summary([link], { owner: true })).toEqual([["perfil:maria secreta", "Maria Secreta", 1]]);
  });

  it("C153 an audience whose rows hold only the link row (the target is out of its reach) lists nothing, and the default is that audience", () => {
    expect(summary([link])).toEqual([]);
    expect(summary([link, mention(3, "tag", "tag", "aberta")]).map((e) => e[0])).toEqual(["tag:aberta"]);
    expect(readableRows([link], true)).toEqual([]);
    expect(readableRows([link], false)).toEqual([link]);
  });

  it("C153 an audience that reads the target (its nota row) lists the entity with the link counted", () => {
    expect(summary([link, home])).toEqual([["perfil:maria secreta", "Maria Secreta", 2]]);
  });

  it("C153 a link row of one name does not borrow another's home note", () => {
    const other = mention(2, "nota", "perfil", "Ana Souza");
    expect(summary([link, other]).map((e) => e[0])).toEqual(["perfil:ana souza"]);
  });
});

describe("C157 the alias-only entity is listed, so an empty answer fails", () => {
  const add = correction(
    1,
    "add",
    "projeto sigilo",
    JSON.stringify({ kind: "projeto", aliases: ["Sigilo X"] }),
    "Projeto Sigilo",
  );

  it("C157 an audience that reads only the alias lists exactly one entity, under Sigilo X (key projeto:sigilo x, files 1, no alias), and never an empty list", () => {
    const listed = computeEntities([mention(2, "nome", "projeto", "Sigilo X")], [add]);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      key: "projeto:sigilo x",
      name: "Sigilo X",
      kind: "projeto",
      files: 1,
      aliases: [],
    });
  });
});

describe("C159 computeEntities reads as a non-owner unless it is told it is the owner", () => {
  const add = correction(
    1,
    "add",
    "bruno lima",
    JSON.stringify({ kind: "perfil", aliases: [] }),
    "Bruno Lima",
  );
  const rows = [mention(1, "nota", "perfil", "Ana Souza"), mention(2, "link", "perfil", "Maria Secreta")];
  const corrections = [
    add,
    correction(2, "rename", "maria secreta", null, "Texto do dono"),
    correction(3, "merge", "ana souza", "maria secreta"),
  ];

  it("C159 with no options an add with no mention, a link row with no home note and a rename of a name no row carries are all left out", () => {
    const read = computeEntities(rows, corrections);
    expect(read.map((e) => [e.key, e.name, e.aliases, e.files])).toEqual([
      ["perfil:ana souza", "Ana Souza", [], 1],
    ]);
    expect(JSON.stringify(read.map((e) => [e.key, e.name, e.aliases]))).not.toMatch(/bruno|maria|dono/i);
  });

  it("C159 told it is the owner it keeps every one of them", () => {
    const owner = computeEntities(rows, corrections, { owner: true });
    expect(owner.map((e) => e.key).sort()).toEqual(["perfil:ana souza", "perfil:bruno lima"]);
    expect(owner.find((e) => e.key === "perfil:ana souza")).toMatchObject({
      name: "Texto do dono",
      files: 2,
    });
  });

  it("C159 the reader, asked with no flag, is the strict one: the view of an audience never holds an add no row carries", async () => {
    const world = await notesViewWorld("mordomo-entidades-default-");
    try {
      world.ctx.db
        .prepare(
          "INSERT INTO entity_overrides (action, a, b, name, created_at) VALUES ('add', 'bruno lima', ?, 'Bruno Lima', 1)",
        )
        .run(JSON.stringify({ kind: "perfil", aliases: [] }));
      world.ctx.entities.invalidate();
      expect(world.ctx.entities.read("devices", () => true).entities).toEqual([]);
      expect(world.ctx.entities.read("owner", () => true, true).entities.map((e) => e.key)).toEqual([
        "perfil:bruno lima",
      ]);
    } finally {
      await world.close();
    }
  });
});

describe("C161 a run is hidden from a device when any line of a multi-file input is", () => {
  let world: NotesViewWorld;
  beforeAll(async () => {
    world = await notesViewWorld("mordomo-entidades-hiddenrun-");
  });
  afterAll(async () => {
    await world.close();
  });

  it("C161 hiddenRun judges every line of a newline-joined input: a readable first line and a hidden second one hide the run, the order and the line ending do not matter, and a run of readable files is not hidden", () => {
    const root = world.indexedRoot("acervo");
    const closed = path.join(root, "fechado");
    world.update((s) => {
      s.folderAccess = [{ path: closed, agents: "read", devices: "hide" }];
    });
    const open = path.join(root, "aberto.md");
    const secret = path.join(closed, "segredo.md");
    const other = path.join(root, "outro.md");
    const runWith = (inputs: Record<string, string>) =>
      world.ctx.runs.create({
        origin: "skill",
        provider: "claude",
        prompt: "a run",
        request: { version: 1, kind: "skill", skillSlug: "brain-summarize", inputs, mode: "read_only" },
        model: null,
        effort: "default",
        mode: "read_only",
        timeoutMs: 60_000,
        profile: "read_only",
        skillSlug: "brain-summarize",
        startedBy: "owner",
      } as never).id;
    const device = deviceRedactor(world.ctx, audienceView(world.ctx, "devices"));
    const owner = deviceRedactor(world.ctx, audienceView(world.ctx, null));
    const cases: Array<[string, string, boolean]> = [
      ["the only line hidden", secret, true],
      ["the first line hidden", `${secret}\n${open}`, true],
      ["the second line hidden", `${open}\n${secret}`, true],
      ["the last of three hidden", `${open}\n${other}\n${secret}`, true],
      ["a CRLF input, the second hidden", `${open}\r\n${secret}`, true],
      ["every line readable", `${open}\n${other}`, false],
      ["a trailing newline, all readable", `${open}\n`, false],
    ];
    for (const [what, sources, hidden] of cases) {
      const id = runWith({ scope: "area:Projetos", sources });
      expect(device.hiddenRun(id), what).toBe(hidden);
      expect(owner.hiddenRun(id), `${what} (owner)`).toBe(false);
      // and what the run emits, writes or is named in follows it
      const event = { type: "run.event", payload: { runId: id, event: { type: "assistant", text: "x" } } };
      expect(device.hiddenEvent(event), `${what} (event)`).toBe(hidden);
      expect(
        device.hiddenArtifact(path.join(world.ctx.paths.artifacts, id, "summary.json")),
        `${what} (artifact)`,
      ).toBe(hidden);
      expect(device.hiddenNotification({ kind: "run", runId: id }), `${what} (notification)`).toBe(hidden);
    }
  });
});
