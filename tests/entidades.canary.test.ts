import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as safeFs from "../core/src/security/safeFs.js";
import { handleMcpRequest } from "../apps/api/src/mcp/stdio.js";
import { httpApi, mordomoTools } from "../apps/api/src/mcp/mordomo.js";
import { sugestoesWorld, type Json, type SugestoesWorld } from "./helpers/sugestoesWorld.js";

/**
 * .specs/features/cerebro-entidades-resumos, C160: the canary sweep, the check that attacks the class. One world plants a
 * unique sentinel (`ZZ-CANARY-<n>`) in every source a device, a run's `rc_` and the principal `mcp` must never see (a
 * folder hidden from all three, a context whose paths are all in it, the owner's own words about its names), then calls
 * every route and tool of the feature as each of them and fails if a sentinel is anywhere in a response: the body, a
 * header, an error message. The owner's control run must find the sentinels it should, so no cell passes on an empty
 * answer. A sentinel is found by its words (lower case, no accents, every run of other characters one space), so a norm,
 * a slug or a key built from it is found too; the caller's own request is taken out of what it gets back first.
 */

vi.mock("../core/src/security/safeFs.js", async (importOriginal) => {
  const actual = await importOriginal<typeof safeFs>();
  return { ...actual, readWorkspaceText: vi.fn(actual.readWorkspaceText) };
});

/** What each sentinel is, for the failure message. */
const SOURCES: Record<number, string> = {
  1: "a hidden note's title",
  2: "a hidden note's front matter alias",
  3: "a hidden note's tag",
  4: "a capitalised term in hidden notes, merged by the owner into a visible entity",
  5: "the name of the hidden folder",
  6: "the title of a hidden note a readable note links to by wikilink",
  7: "the name and id of a context whose paths are all hidden",
  8: "the owner's rename text of a hidden-only name",
  9: "an add's name, only in hidden notes",
  10: "that add's alias",
  11: "an add's name whose alias is mentioned in a readable note",
  12: "a second hidden-only term, renamed (8) and merged by the owner",
  13: "the area of a hidden indexed folder",
  14: "a rejected suggestion's name",
  15: "a sentence in a hidden note's text",
};
const SENTINELS = Object.keys(SOURCES).map(Number);
const word = (n: number) => `ZZ-CANARY-${n}`;
/** The sentinel of 4 and 12 is a term (letters only, capitalised words). */
const TERM = { 4: "ZZ CANARY FOUR", 12: "ZZ CANARY TWELVE" } as const;
const needleOf = (n: number) => fold(n in TERM ? TERM[n as 4 | 12] : word(n));

function fold(text: string): string {
  return ` ${text
    .replace(/\\[nrt]/g, " ")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;
}

/** The sentinels found in `text`, once the request's own words are taken out. */
function found(text: string, own: string[] = []): number[] {
  let body = text;
  for (const piece of own) if (piece) body = body.split(piece).join("");
  const seen = fold(body);
  return SENTINELS.filter((n) => seen.includes(needleOf(n)));
}

type Who = "device" | "run" | "mcp";
const AUDIENCES: Who[] = ["device", "run", "mcp"];

interface Got {
  status: number;
  /** The body, the headers and the error message as one text. */
  text: string;
  body: Json;
}

let w: SugestoesWorld;
let headersOf: Record<Who | "owner", Record<string, string>>;
let tools: (name: string, args?: Json) => Promise<{ text: string; isError: boolean }>;
let batchRun = "";
const keys: Record<string, string[]> = {};

const mcpAs = (world: SugestoesWorld) => ({
  ...world.owner(),
  "x-mordomo-as": "mcp",
  "x-mordomo-client": "claude-code",
});

async function http(who: Who | "owner", method: string, url: string, payload?: Json): Promise<Got> {
  const { "content-type": type, ...bare } = headersOf[who];
  const res = await w.app.inject({
    method: method as "GET",
    url,
    headers: payload !== undefined ? { ...bare, "content-type": type ?? "application/json" } : bare,
    ...(payload !== undefined ? { payload } : {}),
  });
  const text = res.body ?? "";
  let body: Json = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  // Everything the caller is told: the answer and its headers, minus what it asked.
  return { status: res.statusCode, text: `${JSON.stringify(res.headers)}\n${text}`, body };
}

beforeAll(async () => {
  w = await sugestoesWorld("mordomo-canary-");
  const root = w.notas;
  const hidden = path.join(root, word(5));
  const hidden2 = w.outside("area-oculta");
  w.update((s) => {
    s.indexedFolders = [...s.indexedFolders, { path: hidden2, area: word(13), enabled: true }];
    s.areas = [...s.areas, word(13)];
    s.contexts = [{ id: word(7).toLowerCase(), name: word(7), paths: [hidden] }];
    s.folderAccess = [
      { path: hidden, agents: "hide", devices: "hide" },
      { path: hidden2, agents: "hide", devices: "hide" },
    ];
    s.memory.recall.graph = { enabled: true };
  });
  const t = Date.now() - 3_600_000;
  // readable
  w.note(
    path.join(root, "pessoas", "ana.md"),
    "---\ntype: profile\ntitle: Ana Souza\n---\nficha aberta.\n",
    t,
  );
  w.note(path.join(root, "a.md"), "# A\n\nFalei com [[maria]] hoje e com o Zeta Aberta.\nnotas #aberta\n", t);
  w.note(path.join(root, "b.md"), "# B\n\nO Zeta Aberta voltou. Reunião com Ana Souza.\n", t);
  // hidden from the device, the run and mcp
  w.note(
    path.join(hidden, "n1.md"),
    `---\ntype: profile\ntitle: ${word(1)}\naliases: [${word(2)}]\ntags: [${word(3)}]\n---\n` +
      `Visita ao ${TERM[4]} e ao ${TERM[12]}. O ${word(9)} e o ${word(11)} estiveram lá. ${word(15)} é o segredo.\n`,
    t,
  );
  w.note(
    path.join(hidden, "n2.md"),
    `# N2\n\nDe novo o ${TERM[4]} e o ${TERM[12]}. ${word(10)} também. ${word(15)}.\n`,
    t,
  );
  w.note(path.join(hidden, "maria.md"), `---\ntype: profile\ntitle: ${word(6)}\n---\nficha fechada.\n`, t);
  w.note(path.join(hidden2, "x.md"), `# X\n\nTexto da área ${word(13)}. ${word(15)}.\n`, t);
  await w.index();

  const post = (body: Json) => w.call("POST", "/api/memory/entities/corrections", body);
  const merged = await post({
    action: "merge",
    key: "perfil:ana souza",
    other: `termo:${fold(TERM[4]).trim()}`,
  });
  expect(merged.status, JSON.stringify(merged.body)).toBe(200);
  const renamed = await post({ action: "rename", key: `termo:${fold(TERM[12]).trim()}`, name: word(8) });
  expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
  const merged2 = await post({
    action: "merge",
    key: "perfil:ana souza",
    other: `termo:${fold(TERM[12]).trim()}`,
  });
  expect(merged2.status, JSON.stringify(merged2.body)).toBe(200);
  const add = w.ctx.db.prepare(
    "INSERT INTO entity_overrides (action, a, b, name, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  add.run(
    "add",
    fold(word(9)).trim(),
    JSON.stringify({ kind: "projeto", aliases: [word(10)] }),
    word(9),
    Date.now(),
  );
  add.run(
    "add",
    fold(word(11)).trim(),
    JSON.stringify({ kind: "projeto", aliases: ["Zeta Aberta"] }),
    word(11),
    Date.now(),
  );
  add.run("reject", fold(word(14)).trim(), null, null, Date.now());
  w.ctx.entities.invalidate();
  await w.index();

  headersOf = {
    owner: w.owner(),
    device: w.device(["content", "monitor", "run", "approve"]),
    run: w.run("read_only").headers,
    mcp: mcpAs(w),
  };
  // a batch the owner starts reads `known` from the agents' entities and the rejected norms
  w.note(path.join(root, "novo.md"), "# Novo\n\nTexto novo.\n", Date.now() + 60_000);
  await w.index();
  const started = await w.start();
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  batchRun = started.body.id;
  await w.settle(batchRun);

  await w.app.listen({ port: 0, host: "127.0.0.1" });
  const { port } = w.app.server.address() as AddressInfo;
  const api = httpApi(`http://127.0.0.1:${port}`, w.ctx.token(), () => "claude-code");
  tools = async (name, args = {}) => {
    const res = (await handleMcpRequest(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
      { name: "mordomo", version: "0", tools: mordomoTools(api) },
    )) as { result: { content: Array<{ text: string }>; isError?: boolean } };
    return { text: res.result.content[0]!.text, isError: res.result.isError === true };
  };

  // the keys each audience's lists give, to open each one
  for (const who of ["owner", ...AUDIENCES] as const) {
    const list = await http(who, "GET", "/api/memory/entities?limit=200");
    keys[who] = (list.body?.items ?? []).map((e: Json) => e.key as string);
  }
}, 120_000);

afterAll(async () => {
  await w.close();
  vi.restoreAllMocks();
});

const enc = encodeURIComponent;
/** The probes of a hidden name a caller might try: keys a leak would have made real. */
const PROBES = [
  `perfil:${fold(word(1)).trim()}`,
  `perfil:${fold(word(6)).trim()}`,
  `termo:${fold(TERM[4]).trim()}`,
  `termo:${fold(TERM[12]).trim()}`,
  `projeto:${fold(word(9)).trim()}`,
  `projeto:${fold(word(11)).trim()}`,
  "perfil:ana souza",
];

/** Every route of the feature (and the reads that carry its names), by what a caller sends. */
const ROUTES: Array<[string, (who: Who) => Promise<Got>, () => string[]]> = [
  ["GET /api/memory/entities", (who) => http(who, "GET", "/api/memory/entities?limit=200"), () => []],
  [
    "GET /api/memory/entities?q=canary",
    (who) => http(who, "GET", "/api/memory/entities?q=canary"),
    () => ["canary"],
  ],
  [
    "GET /api/memory/entities?q=ZZ CANARY FOUR",
    (who) => http(who, "GET", `/api/memory/entities?q=${enc(TERM[4])}`),
    () => [TERM[4], enc(TERM[4])],
  ],
  [
    "GET /api/memory/entities?kind=termo",
    (who) => http(who, "GET", "/api/memory/entities?kind=termo"),
    () => [],
  ],
  [
    "GET /api/memory/entities?kind=projeto",
    (who) => http(who, "GET", "/api/memory/entities?kind=projeto"),
    () => [],
  ],
  [
    "GET /api/memory/entities?context=<hidden>",
    (who) => http(who, "GET", `/api/memory/entities?context=${enc(word(7).toLowerCase())}`),
    () => [word(7).toLowerCase()],
  ],
  [
    "GET /api/memory/entities/:key (each key the list gives and each probe)",
    async (who) => {
      const all = [...new Set([...(keys[who] ?? []), ...PROBES])];
      const answers: Got[] = [];
      for (const key of all) answers.push(await http(who, "GET", `/api/memory/entities/${enc(key)}`));
      return {
        status: 200,
        text: answers.map((a, i) => a.text.split(all[i]!).join("")).join("\n"),
        body: null,
      };
    },
    () => [],
  ],
  [
    "GET /api/memory/entities/:key?context=<hidden>",
    (who) =>
      http(
        who,
        "GET",
        `/api/memory/entities/${enc("perfil:ana souza")}?context=${enc(word(7).toLowerCase())}`,
      ),
    () => [word(7).toLowerCase()],
  ],
  [
    "GET /api/memory/entities/suggestions",
    (who) => http(who, "GET", "/api/memory/entities/suggestions"),
    () => [],
  ],
  ["GET /api/memory/summaries", (who) => http(who, "GET", "/api/memory/summaries"), () => []],
  [
    "GET /api/memory/summaries/context/<hidden>",
    (who) => http(who, "GET", `/api/memory/summaries/context/${enc(word(7).toLowerCase())}`),
    () => [word(7).toLowerCase()],
  ],
  [
    "GET /api/memory/summaries/area/<hidden area>",
    (who) => http(who, "GET", `/api/memory/summaries/area/${enc(word(13))}`),
    () => [word(13), enc(word(13))],
  ],
  [
    "GET /api/memory/summaries/area/Projetos",
    (who) => http(who, "GET", "/api/memory/summaries/area/Projetos"),
    () => [],
  ],
  [
    "GET /api/memory/links?p=a.md",
    (who) => http(who, "GET", `/api/memory/links?p=${enc(path.join(w.notas, "a.md"))}`),
    () => [path.join(w.notas, "a.md"), enc(path.join(w.notas, "a.md"))],
  ],
  [
    "GET /api/memory/links?p=<hidden note>",
    (who) => http(who, "GET", `/api/memory/links?p=${enc(path.join(w.notas, word(5), "maria.md"))}`),
    () => [path.join(w.notas, word(5), "maria.md"), enc(path.join(w.notas, word(5), "maria.md"))],
  ],
  [
    "GET /api/memory/search?q=Visita",
    (who) => http(who, "GET", "/api/memory/search?q=Visita&limit=20"),
    () => ["Visita"],
  ],
  [
    "GET /api/memory/search?q=segredo",
    (who) => http(who, "GET", "/api/memory/search?q=segredo&limit=20"),
    () => ["segredo"],
  ],
  [
    "GET /api/memory/recall (graph on)",
    (who) => http(who, "GET", "/api/memory/recall?q=Ana%20Souza%20Zeta%20Aberta%20segredo&record=false"),
    () => ["Ana Souza Zeta Aberta segredo", "Ana%20Souza%20Zeta%20Aberta%20segredo"],
  ],
  [
    "GET /api/memory/note?p=<hidden note>",
    (who) => http(who, "GET", `/api/memory/note?p=${enc(path.join(w.notas, word(5), "n1.md"))}`),
    () => [path.join(w.notas, word(5), "n1.md"), enc(path.join(w.notas, word(5), "n1.md"))],
  ],
  ["GET /api/contexts", (who) => http(who, "GET", "/api/contexts"), () => []],
  ["GET /api/runs (the batch's run among them)", (who) => http(who, "GET", "/api/runs?limit=50"), () => []],
  [
    "GET /api/runs/:id (the batch's `known` input)",
    (who) => http(who, "GET", `/api/runs/${batchRun}`),
    () => [batchRun],
  ],
];

describe("C160 the owner's control run finds the sentinels it should", () => {
  it("C160 owner: the entities, their detail, the summaries, the contexts, the links and the batch's inputs hold the sentinels the owner may read", async () => {
    const list = await http("owner", "GET", "/api/memory/entities?limit=200");
    const names = list.body.items.map((e: Json) => e.name as string);
    // the rename is the visible entity's name, the adds and the linked title entities of their own
    expect(names).toEqual(expect.arrayContaining([word(8), word(9), word(1), word(6)]));
    expect(found(list.text)).toEqual(expect.arrayContaining([1, 4, 6, 8, 9, 10, 11]));
    const detail = await http("owner", "GET", `/api/memory/entities/${enc("perfil:ana souza")}`);
    expect(found(detail.text)).toEqual(expect.arrayContaining([4, 8]));
    const summaries = await http("owner", "GET", "/api/memory/summaries");
    expect(found(summaries.text)).toEqual(expect.arrayContaining([7, 13]));
    const links = await http("owner", "GET", `/api/memory/links?p=${enc(path.join(w.notas, "a.md"))}`);
    expect(found(links.text, [path.join(w.notas, "a.md")])).toEqual(expect.arrayContaining([5]));
    const search = await http("owner", "GET", "/api/memory/search?q=segredo&limit=20");
    expect(found(search.text, ["segredo"])).toEqual(expect.arrayContaining([5, 15]));
    const contexts = await http("owner", "GET", "/api/contexts");
    expect(found(contexts.text)).toEqual(expect.arrayContaining([7]));
    const run = await http("owner", "GET", `/api/runs/${batchRun}`);
    expect(found(run.text, [batchRun])).toEqual(expect.arrayContaining([14]));
    expect(found((await tools("entities", { query: "canary" })).text)).toEqual([]);
  });

  it("C160 the readable control: the visible entity and the alias of the add are there for every audience", async () => {
    for (const who of AUDIENCES) {
      const list = await http(who, "GET", "/api/memory/entities?limit=200");
      expect(list.status, who).toBe(200);
      expect(
        list.body.items.map((e: Json) => e.name),
        who,
      ).toEqual(expect.arrayContaining(["Ana Souza"]));
      expect(JSON.stringify(list.body.items), who).toMatch(/Zeta Aberta/);
    }
  });
});

describe("C160 every planted sentinel is reachable by the owner", () => {
  it("C160 the owner's answers, taken together, hold every one of the 15 sentinels, so none is planted where nothing could ever show it", async () => {
    const seen = new Set<number>();
    for (const [, call] of ROUTES) for (const n of found((await call("owner" as Who)).text)) seen.add(n);
    const detail = await http("owner", "GET", `/api/memory/entities/${enc("perfil:ana souza")}`);
    for (const n of found(detail.text)) seen.add(n);
    expect(SENTINELS.filter((n) => !seen.has(n)).map((n) => `${word(n)} (${SOURCES[n]})`)).toEqual([]);
  });
});

describe("C160 the cells are not vacuous", () => {
  it("C160 the owner is answered 200 by every route cell, so a mistyped route cannot make a cell pass", async () => {
    for (const [route, call] of ROUTES) {
      const got = await call("owner" as Who);
      expect(got.status, route).toBe(200);
    }
  });

  it("C160 a non-owner reads what it may: the entity list, a visible entity's detail, the visible summary and the open note, and is refused the owner's suggestions", async () => {
    for (const who of AUDIENCES) {
      const detail = await http(who, "GET", `/api/memory/entities/${enc("perfil:ana souza")}`);
      expect(detail.status, who).toBe(200);
      expect(detail.body.name, who).toBe("Ana Souza");
      if (who !== "run") {
        // a run's own credential is not served the note route
        const note = await http(who, "GET", `/api/memory/note?p=${enc(path.join(w.notas, "a.md"))}`);
        expect(note.status, who).toBe(200);
        expect(note.text, who).toContain("Zeta Aberta");
      }
      const suggestions = await http(who, "GET", "/api/memory/entities/suggestions");
      expect(suggestions.status, who).toBe(403);
    }
    expect((await tools("entities", { query: "ana" })).text).toContain("Ana Souza");
    expect((await tools("search", { query: "Reunião" })).text).toContain("b.md");
    expect((await tools("note_read", { path: path.join(w.notas, "a.md") })).text).toContain("Zeta Aberta");
  });
});

describe("C160 no sentinel in any route's answer, by audience", () => {
  for (const [route, call, ownOf] of ROUTES)
    for (const who of AUDIENCES)
      it(`C160 ${who} · ${route}`, async () => {
        const got = await call(who);
        expect(
          found(got.text, ownOf()).map((n) => `${word(n)} (${SOURCES[n]})`),
          `${who} ${route} ${got.status}`,
        ).toEqual([]);
      });
});

describe("C160 no sentinel in any tool's answer, for the principal mcp", () => {
  const CALLS: Array<[string, Json, string[]]> = [
    ["entities", {}, []],
    ["entities", { query: "canary" }, ["canary"]],
    ["entities", { query: "ZZ CANARY FOUR" }, ["ZZ CANARY FOUR"]],
    ["entities", { kind: "projeto" }, []],
    ["entity", { name: "Ana Souza" }, []],
    ["entity", { name: word(6) }, [word(6)]],
    ["entity", { name: word(9) }, [word(9)]],
    ["entity", { name: TERM[4] }, [TERM[4]]],
    ["entity", { key: `termo:${fold(TERM[12]).trim()}` }, [`termo:${fold(TERM[12]).trim()}`]],
    ["summary", { context: word(7).toLowerCase() }, [word(7).toLowerCase()]],
    ["summary", { area: word(13) }, [word(13)]],
    ["summary", { area: "Projetos" }, []],
    ["search", { query: "segredo" }, ["segredo"]],
    ["search", { query: "Visita" }, ["Visita"]],
    ["links", { path: path.join("a.md") }, ["a.md"]],
    ["recall", { query: "Ana Souza Zeta Aberta segredo" }, ["Ana Souza Zeta Aberta segredo"]],
    ["note_read", { path: "ZZ-CANARY-5/n1.md" }, ["ZZ-CANARY-5/n1.md", "ZZ-CANARY-5"]],
  ];
  for (const [tool, args, own] of CALLS)
    it(`C160 mcp · ${tool} ${JSON.stringify(args)}`, async () => {
      const call = { ...args };
      if (tool === "links") call.path = path.join(w.notas, "a.md");
      if (tool === "note_read") call.path = path.join(w.notas, word(5), "n1.md");
      const own2 =
        tool === "links"
          ? [path.join(w.notas, "a.md")]
          : tool === "note_read"
            ? [path.join(w.notas, word(5), "n1.md")]
            : own;
      const got = await tools(tool, call);
      expect(
        found(got.text, own2).map((n) => `${word(n)} (${SOURCES[n]})`),
        got.text.slice(0, 300),
      ).toEqual([]);
    });
});
