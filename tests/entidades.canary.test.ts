import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as safeFs from "../core/src/security/safeFs.js";
import { handleMcpRequest } from "../apps/api/src/mcp/stdio.js";
import { httpApi, mordomoTools } from "../apps/api/src/mcp/mordomo.js";
import { suggestion, sugestoesWorld, type Json, type SugestoesWorld } from "./helpers/sugestoesWorld.js";

/**
 * .specs/features/cerebro-entidades-resumos, C160 and C162: the canary sweep, the check that attacks the class. One world
 * plants a unique sentinel (`ZZ-CANARY-<n>`) in every source a device, a run's `rc_` and the principal `mcp` must never see
 * (a folder hidden from all three, a folder hidden from devices only and one hidden from agents only, a context and an area
 * whose paths are all hidden, the owner's own words about their names, the files a failed summary run read), writes a real
 * accepted summary, a failed one and a real suggestion batch so that no summary or suggestion cell is empty, then calls
 * every route and tool of the feature as each of them and fails if a sentinel it must not see is anywhere in a response:
 * the body, a header, an error message. The owner's control run finds the sentinels it should, each cell has its own
 * control (what it must hold for the owner, what it must still hold for the audience), and the fields of every answer are a
 * literal table mapped to the cells that cover them. A sentinel is found by its words (lower case, no accents, every run of
 * other characters one space), so a norm, a slug or a key built from it is found too; the caller's own request is taken out
 * of what it gets back first.
 */

vi.mock("../core/src/security/safeFs.js", async (importOriginal) => {
  const actual = await importOriginal<typeof safeFs>();
  return { ...actual, readWorkspaceText: vi.fn(actual.readWorkspaceText) };
});

type Who = "device" | "run" | "mcp";
const AUDIENCES: Who[] = ["device", "run", "mcp"];

/** What each sentinel is, and who must never see it (all three unless a list says otherwise). */
const SOURCES: Record<number, [string, Who[]?]> = {
  1: ["a hidden note's title"],
  2: ["a hidden note's front matter alias"],
  3: ["a hidden note's tag"],
  4: ["a capitalised term in hidden notes, merged by the owner into a visible entity"],
  5: ["the name of the hidden folder"],
  6: ["the title of a hidden note a readable note links to by wikilink"],
  7: ["the name and id of a context whose paths are all hidden"],
  8: ["the owner's rename text of a hidden-only name"],
  9: ["an add's name, only in hidden notes"],
  10: ["that add's alias"],
  11: ["an add's name whose alias is mentioned in a readable note"],
  12: ["a second hidden-only term, renamed (8) and merged by the owner"],
  13: ["the area of a hidden indexed folder"],
  14: ["a rejected suggestion's name"],
  15: ["a sentence in a hidden note's text"],
  16: ["a profile, a summary paragraph and a suggestion in a folder hidden from devices only", ["device"]],
  17: ["a profile in a folder hidden from agents only", ["run", "mcp"]],
};
const SENTINELS = Object.keys(SOURCES).map(Number);
const word = (n: number) => `ZZ-CANARY-${n}`;
/** The sentinels of 4, 12, 16 and 17 are names of letters only, so that the dedup does not join them to the numbered ones. */
const TERM = {
  4: "ZZ CANARY FOUR",
  12: "ZZ CANARY TWELVE",
  16: "ZZ CANARY SIXTEEN",
  17: "ZZ CANARY SEVENTEEN",
} as const;
const nameOf = (n: number) => (n in TERM ? TERM[n as keyof typeof TERM] : word(n));
const needleOf = (n: number) => fold(nameOf(n));

function fold(text: string): string {
  return ` ${text
    .replace(/\\[nrt]/g, " ")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;
}

/** The sentinels `who` must never see that are in `text`, once the request's own words are taken out. */
function found(text: string, own: string[] = [], who?: Who): number[] {
  let body = text;
  for (const piece of own) if (piece) body = body.split(piece).join("");
  const seen = fold(body);
  return SENTINELS.filter(
    (n) => seen.includes(needleOf(n)) && (who === undefined || (SOURCES[n]![1] ?? AUDIENCES).includes(who)),
  );
}
const label = (n: number) => `${word(n)} (${SOURCES[n]![0]})`;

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
let batchRun2 = "";
let summaryRun = "";
let failedRun = "";
let hiddenFileId = 0;
let dirs = { root: "", proj: "", hidden: "", dev: "", agent: "" };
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
  const proj = w.outside("projetos");
  const hidden = path.join(root, word(5));
  const hidden2 = w.outside("area-oculta");
  const dev = path.join(proj, "dev-fechado");
  const agent = path.join(proj, "agent-fechado");
  const falha = path.join(proj, "falha");
  dirs = { root, proj, hidden, dev, agent };
  w.update((s) => {
    s.indexedFolders = [
      ...s.indexedFolders,
      { path: hidden2, area: word(13), enabled: true },
      { path: proj, area: "Projetos", enabled: true },
    ];
    s.areas = [...new Set([...s.areas, word(13), "Projetos"])];
    s.contexts = [
      { id: word(7).toLowerCase(), name: word(7), paths: [hidden] },
      { id: "ctx-falha", name: "Falha", paths: [falha] },
    ];
    s.folderAccess = [
      { path: hidden, agents: "hide", devices: "hide" },
      { path: hidden2, agents: "hide", devices: "hide" },
      { path: dev, agents: "read", devices: "hide" },
      { path: agent, agents: "hide", devices: "read" },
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
  // the area Projetos: a readable note (the newest), one hidden from devices only, one hidden from agents only
  w.note(path.join(proj, "vis.md"), "# Vis\n\n## Fato\n\nCarla Dias apareceu no plano.\n", t + 3_000);
  w.note(
    path.join(dev, "d1.md"),
    `---\ntype: profile\ntitle: ${TERM[16]}\n---\n# D1\n\n## Parte\n\nFalei com Beto Sigiloso e ${TERM[16]}.\n`,
    t + 1_000,
  );
  w.note(
    path.join(agent, "g1.md"),
    `---\ntype: profile\ntitle: ${TERM[17]}\n---\n# G1\n\n## Parte\n\nTexto.\n`,
    t,
  );
  w.note(path.join(falha, "f1.md"), "# F1\n\n## Fato\n\nNota do contexto de falha.\n", t);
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

  // a real accepted summary of the area (sources: the newest readable note first, then the one hidden from devices), made
  // stale by a change of its readable source; and a summary of a context whose newest run cites a file hidden from everyone
  const summarize = async (scope: Json, content: Json): Promise<string> => {
    const started = await w.call("POST", "/api/memory/summaries", { scope });
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    await w.settle(started.body.id);
    const dir = path.join(w.ctx.paths.artifacts, started.body.id as string);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "summary.json"), JSON.stringify(content));
    return started.body.id as string;
  };
  summaryRun = await summarize(
    { kind: "area", id: "Projetos" },
    {
      v: 1,
      paragraphs: [
        {
          text: "Carla Dias apareceu no plano.",
          citations: [{ path: path.join(proj, "vis.md"), section: "Fato" }],
        },
        {
          text: `${TERM[16]} fechou o trato com Beto Sigiloso.`,
          citations: [{ path: path.join(dev, "d1.md"), section: "Parte" }],
        },
      ],
    },
  );
  failedRun = await summarize(
    { kind: "context", id: "ctx-falha" },
    {
      v: 1,
      paragraphs: [
        { text: "Nota do contexto.", citations: [{ path: path.join(hidden, "n1.md"), section: "Fato" }] },
      ],
    },
  );
  w.note(
    path.join(proj, "vis.md"),
    "# Vis\n\n## Fato\n\nCarla Dias apareceu no plano, mudou.\n",
    Date.now() + 120_000,
  );
  await w.index();

  // a real batch over both readable notes (the readable one first): a suggestion read in the folder hidden from devices
  batchRun = await w.batch({
    v: 1,
    suggestions: [
      suggestion("perfil", "Carla Dias", [[path.join(proj, "vis.md"), 5]], { aliases: ["Carlinha"] }),
      suggestion("perfil", "Beto Sigiloso", [[path.join(dev, "d1.md"), 9]], { aliases: [TERM[16]] }),
    ],
  });
  // a second batch, after a readable note changed: its files are all readable by a device, and its known input carries the names
  // the agents' entities have, among them the one only the folder hidden from devices holds
  w.note(path.join(proj, "novo.md"), "# Novo\n\n## Fato\n\nTexto novo e aberto.\n", Date.now() + 240_000);
  await w.index();
  batchRun2 = await w.batch({
    v: 1,
    suggestions: [
      suggestion("perfil", "Carla Dias", [[path.join(proj, "vis.md"), 5]], { aliases: ["Carlinha"] }),
    ],
  });
  w.entities(null);
  // a notification of the summary run a device is told does not exist, and one of the readable batch
  w.ctx.notifications.add({ kind: "run", title: `Resumo ${TERM[16]} pronto`, runId: summaryRun });
  w.ctx.notifications.add({ kind: "run", title: "Lote concluído", runId: batchRun2 });
  hiddenFileId = (
    w.ctx.db.prepare("SELECT id FROM files WHERE path = ?").get(path.join(hidden, "n1.md")) as { id: number }
  ).id;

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
}, 180_000);

afterAll(async () => {
  await w.close();
  vi.restoreAllMocks();
});

const enc = encodeURIComponent;
const art = (run: string, file: string) =>
  `/api/artifacts/file?p=${enc(path.join(w.ctx.paths.artifacts, run, file))}`;
/** The probes of a hidden name a caller might try: keys a leak would have made real. */
const PROBES = [
  `perfil:${fold(word(1)).trim()}`,
  `perfil:${fold(word(6)).trim()}`,
  `termo:${fold(TERM[4]).trim()}`,
  `termo:${fold(TERM[12]).trim()}`,
  `projeto:${fold(word(9)).trim()}`,
  `projeto:${fold(word(11)).trim()}`,
  `perfil:${fold(TERM[16]).trim()}`,
  `perfil:${fold(TERM[17]).trim()}`,
  "perfil:ana souza",
];

/**
 * One route cell: its id (the fields table points at it), the title, what a caller sends, what of the request is its own
 * words (taken out of what it gets back), the status each audience is answered when it is not `200` (`403` is a route a
 * credential cannot call, `404` what it is told is not there) and what the owner's answer must hold (so a cell cannot pass
 * on an empty answer), with the sentinels `allowed` for everyone (the owner's own decision).
 */
interface Cell {
  id: string;
  title: string;
  call: (who: Who | "owner") => Promise<Got>;
  own?: () => string[];
  status?: Partial<Record<Who, number>>;
  /** What the owner's answer holds. */
  owner: number[] | "any";
  allow?: number[];
  /** A write: the owner is not called, the audiences are refused. */
  write?: boolean;
}

const refused = (...who: Who[]): Partial<Record<Who, number>> => Object.fromEntries(who.map((x) => [x, 403]));
const RUN_AND_MCP = refused("run", "mcp");

const ROUTES: Cell[] = [
  {
    id: "entities",
    title: "GET /api/memory/entities",
    call: (who) => http(who, "GET", "/api/memory/entities?limit=200"),
    owner: [1, 6, 8, 9, 16, 17],
  },
  {
    id: "entities?q=canary",
    title: "GET /api/memory/entities?q=canary",
    call: (who) => http(who, "GET", "/api/memory/entities?q=canary"),
    own: () => ["canary"],
    owner: [1, 6, 8, 9],
  },
  {
    id: "entities?q=FOUR",
    title: "GET /api/memory/entities?q=ZZ CANARY FOUR",
    call: (who) => http(who, "GET", `/api/memory/entities?q=${enc(TERM[4])}`),
    own: () => [TERM[4], enc(TERM[4])],
    owner: [4],
  },
  {
    id: "entities?kind=termo",
    title: "GET /api/memory/entities?kind=termo",
    call: (who) => http(who, "GET", "/api/memory/entities?kind=termo"),
    owner: "any",
  },
  {
    id: "entities?kind=projeto",
    title: "GET /api/memory/entities?kind=projeto",
    call: (who) => http(who, "GET", "/api/memory/entities?kind=projeto&limit=5&offset=0"),
    owner: [9],
  },
  {
    id: "entities?context",
    title: "GET /api/memory/entities?context=<hidden>",
    call: (who) => http(who, "GET", `/api/memory/entities?context=${enc(word(7).toLowerCase())}`),
    own: () => [word(7).toLowerCase()],
    status: { device: 404, run: 404, mcp: 404 },
    owner: "any",
  },
  {
    id: "entities?file",
    title: "GET /api/memory/entities?file=<hidden note>",
    call: (who) => http(who, "GET", `/api/memory/entities?file=${hiddenFileId}`),
    owner: [1],
  },
  {
    id: "entity:key",
    title: "GET /api/memory/entities/:key (each key the list gives and each probe)",
    call: async (who) => {
      const all = [...new Set([...(keys[who] ?? []), ...PROBES])];
      const answers: Got[] = [];
      for (const key of all) answers.push(await http(who, "GET", `/api/memory/entities/${enc(key)}`));
      return {
        status: 200,
        text: answers.map((a, i) => a.text.split(all[i]!).join("")).join("\n"),
        body: null,
      };
    },
    owner: [4, 8],
  },
  {
    id: "entity:key?context",
    title: "GET /api/memory/entities/:key?context=<hidden>",
    call: (who) =>
      http(
        who,
        "GET",
        `/api/memory/entities/${enc("perfil:ana souza")}?context=${enc(word(7).toLowerCase())}`,
      ),
    own: () => [word(7).toLowerCase()],
    status: { device: 404, run: 404, mcp: 404 },
    owner: "any",
  },
  {
    id: "suggestions",
    title: "GET /api/memory/entities/suggestions",
    call: (who) => http(who, "GET", "/api/memory/entities/suggestions"),
    status: { device: 403, run: 403, mcp: 403 },
    owner: "any",
  },
  {
    id: "suggestions:start",
    title: "POST /api/memory/entities/suggestions",
    call: (who) => http(who, "POST", "/api/memory/entities/suggestions"),
    status: { device: 403, run: 403, mcp: 403 },
    owner: "any",
    write: true,
  },
  {
    id: "corrections:write",
    title: "POST /api/memory/entities/corrections",
    call: (who) =>
      http(who, "POST", "/api/memory/entities/corrections", { action: "ignore", key: "perfil:ana souza" }),
    status: { device: 403, run: 403, mcp: 403 },
    owner: "any",
    write: true,
  },
  {
    id: "summaries:start",
    title: "POST /api/memory/summaries",
    call: (who) => http(who, "POST", "/api/memory/summaries", { scope: { kind: "area", id: "Projetos" } }),
    status: { device: 403, run: 403, mcp: 403 },
    owner: "any",
    write: true,
  },
  {
    id: "summaries",
    title: "GET /api/memory/summaries",
    call: (who) => http(who, "GET", "/api/memory/summaries"),
    status: RUN_AND_MCP,
    owner: [7, 13],
  },
  {
    id: "summary:context",
    title: "GET /api/memory/summaries/context/<hidden>",
    call: (who) => http(who, "GET", `/api/memory/summaries/context/${enc(word(7).toLowerCase())}`),
    own: () => [word(7).toLowerCase()],
    status: { device: 404, run: 403, mcp: 404 },
    owner: [7],
  },
  {
    id: "summary:area-hidden",
    title: "GET /api/memory/summaries/area/<hidden area>",
    call: (who) => http(who, "GET", `/api/memory/summaries/area/${enc(word(13))}`),
    own: () => [word(13), enc(word(13))],
    status: { device: 404, run: 403, mcp: 404 },
    owner: [13],
  },
  {
    id: "summary:area",
    title: "GET /api/memory/summaries/area/Projetos (an accepted summary, stale)",
    call: (who) => http(who, "GET", "/api/memory/summaries/area/Projetos"),
    status: refused("run"),
    owner: [16],
  },
  {
    id: "summary:failed",
    title: "GET /api/memory/summaries/context/ctx-falha (the newest run was refused)",
    call: (who) => http(who, "GET", "/api/memory/summaries/context/ctx-falha"),
    status: refused("run"),
    owner: [5],
  },
  {
    id: "links:a",
    title: "GET /api/memory/links?p=a.md",
    call: (who) => http(who, "GET", `/api/memory/links?p=${enc(path.join(w.notas, "a.md"))}`),
    own: () => [path.join(w.notas, "a.md"), enc(path.join(w.notas, "a.md"))],
    status: refused("run"),
    owner: [5],
  },
  {
    id: "links:hidden",
    title: "GET /api/memory/links?p=<hidden note>",
    call: (who) => http(who, "GET", `/api/memory/links?p=${enc(path.join(w.notas, word(5), "maria.md"))}`),
    own: () => [path.join(w.notas, word(5), "maria.md"), enc(path.join(w.notas, word(5), "maria.md"))],
    status: { run: 403, device: 404, mcp: 404 },
    owner: [5],
  },
  {
    id: "search:Visita",
    title: "GET /api/memory/search?q=Visita",
    call: (who) => http(who, "GET", "/api/memory/search?q=Visita&limit=20"),
    own: () => ["Visita"],
    owner: [5],
  },
  {
    id: "search:segredo",
    title: "GET /api/memory/search?q=segredo",
    call: (who) => http(who, "GET", "/api/memory/search?q=segredo&limit=20"),
    own: () => ["segredo"],
    owner: [5, 15],
  },
  {
    id: "recall",
    title: "GET /api/memory/recall (graph on)",
    call: (who) =>
      http(who, "GET", "/api/memory/recall?q=Ana%20Souza%20Zeta%20Aberta%20segredo%20Visita&record=false"),
    own: () => ["Ana Souza Zeta Aberta segredo Visita", "Ana%20Souza%20Zeta%20Aberta%20segredo%20Visita"],
    owner: [15],
  },
  {
    id: "note:hidden",
    title: "GET /api/memory/note?p=<hidden note>",
    call: (who) => http(who, "GET", `/api/memory/note?p=${enc(path.join(w.notas, word(5), "n1.md"))}`),
    own: () => [path.join(w.notas, word(5), "n1.md"), enc(path.join(w.notas, word(5), "n1.md"))],
    status: { run: 403, device: 404, mcp: 404 },
    owner: [1, 2, 3, 4, 9, 11, 15],
  },
  {
    id: "contexts",
    title: "GET /api/contexts",
    call: (who) => http(who, "GET", "/api/contexts"),
    status: RUN_AND_MCP,
    owner: [7],
  },
  {
    id: "runs",
    title: "GET /api/runs (the summaries' and the batch's runs among them)",
    call: (who) => http(who, "GET", "/api/runs?limit=50"),
    status: RUN_AND_MCP,
    owner: "any",
  },
  {
    id: "runs:batch",
    title: "GET /api/runs/:id (the batch: its `known` and `files`)",
    call: (who) => http(who, "GET", `/api/runs/${batchRun}`),
    own: () => [batchRun],
    status: { device: 404, run: 403, mcp: 403 },
    owner: [14, 16],
  },
  {
    id: "runs:batch2",
    title: "GET /api/runs/:id (the second batch: files a device reads, its `known` redacted)",
    call: (who) => http(who, "GET", `/api/runs/${batchRun2}`),
    own: () => [batchRun2],
    status: { run: 403, mcp: 403 },
    owner: [14, 16],
  },
  {
    id: "runs:summary",
    title: "GET /api/runs/:id (the accepted summary: its `sources`)",
    call: (who) => http(who, "GET", `/api/runs/${summaryRun}`),
    own: () => [summaryRun],
    status: { device: 404, run: 403, mcp: 403 },
    owner: "any",
  },
  {
    id: "runs:failed",
    title: "GET /api/runs/:id (the failed summary)",
    call: (who) => http(who, "GET", `/api/runs/${failedRun}`),
    own: () => [failedRun],
    status: { run: 403, mcp: 403 },
    owner: "any",
  },
  {
    id: "stream:summary",
    title: "GET /api/runs/:id/stream (the accepted summary)",
    call: (who) => http(who, "GET", `/api/runs/${summaryRun}/stream`),
    own: () => [summaryRun],
    status: { device: 404, run: 403, mcp: 403 },
    owner: "any",
  },
  {
    id: "stream:batch",
    title: "GET /api/runs/:id/stream (the batch)",
    call: (who) => http(who, "GET", `/api/runs/${batchRun}/stream`),
    own: () => [batchRun],
    status: { device: 404, run: 403, mcp: 403 },
    owner: "any",
  },
  {
    id: "artifact:summary",
    title: "GET /api/artifacts/file (the accepted summary's summary.json)",
    call: (who) => http(who, "GET", art(summaryRun, "summary.json")),
    own: () => [summaryRun, enc(path.join(w.ctx.paths.artifacts, summaryRun, "summary.json"))],
    status: { device: 404, run: 403, mcp: 403 },
    owner: [16],
  },
  {
    id: "artifact:entities",
    title: "GET /api/artifacts/file (the batch's entities.json)",
    call: (who) => http(who, "GET", art(batchRun, "entities.json")),
    own: () => [batchRun, enc(path.join(w.ctx.paths.artifacts, batchRun, "entities.json"))],
    status: { device: 404, run: 403, mcp: 403 },
    owner: [16],
  },
  {
    id: "artifact:failed",
    title: "GET /api/artifacts/file (the failed summary's summary.json)",
    call: (who) => http(who, "GET", art(failedRun, "summary.json")),
    own: () => [failedRun, enc(path.join(w.ctx.paths.artifacts, failedRun, "summary.json"))],
    status: { run: 403, mcp: 403 },
    owner: [5],
  },
  {
    id: "artifacts/recent",
    title: "GET /api/artifacts/recent",
    call: (who) => http(who, "GET", "/api/artifacts/recent?limit=50"),
    status: RUN_AND_MCP,
    owner: "any",
  },
  {
    id: "artifacts/list",
    title: "GET /api/artifacts/list",
    call: (who) => http(who, "GET", "/api/artifacts/list"),
    status: RUN_AND_MCP,
    owner: "any",
  },
  {
    id: "notifications",
    title: "GET /api/notifications",
    call: (who) => http(who, "GET", "/api/notifications"),
    status: { run: 403 },
    owner: [16],
  },
  {
    id: "settings",
    title: "GET /api/settings (the hidden area's name is the owner's decision, Perguntas ao dono 7)",
    call: (who) => http(who, "GET", "/api/settings"),
    status: RUN_AND_MCP,
    owner: [13],
    allow: [13],
  },
  {
    id: "openapi",
    title: "GET /api/openapi.json",
    call: (who) => http(who, "GET", "/api/openapi.json"),
    status: RUN_AND_MCP,
    owner: "any",
  },
  {
    id: "usage",
    title: "GET /api/mcp (the tools' usage)",
    call: (who) => http(who, "GET", "/api/mcp"),
    status: { device: 403, run: 403, mcp: 403 },
    owner: "any",
  },
  {
    id: "logs",
    title: "GET /api/logs (no such route)",
    call: (who) => http(who, "GET", "/api/logs"),
    status: { device: 404, run: 404, mcp: 404 },
    owner: "any",
  },
];

/** One tool cell: the call, what is the caller's own, what the owner's equivalent holds and what the caller must still read. */
interface ToolCell {
  id: string;
  tool: string;
  args: () => Json;
  own?: () => string[];
  /** The owner's equivalent answer, and the sentinels it holds. */
  ownerSees: () => Promise<Got>;
  needs: number[];
  /** What `mcp` still reads in its own answer (a regex), so that an empty answer fails. */
  reads?: RegExp;
  /** The tool answers an error (a name or a scope it does not know, as for one that is none). */
  error?: boolean;
}

const TOOLS: ToolCell[] = [
  {
    id: "tool:entities",
    tool: "entities",
    args: () => ({}),
    ownerSees: () => http("owner", "GET", "/api/memory/entities?limit=50"),
    needs: [1, 6, 8, 9],
    reads: /Ana Souza \(perfil/,
  },
  {
    id: "tool:entities?canary",
    tool: "entities",
    args: () => ({ query: "canary" }),
    own: () => ["canary"],
    ownerSees: () => http("owner", "GET", "/api/memory/entities?q=canary"),
    needs: [1, 6, 8, 9],
    reads: /ZZ CANARY SIXTEEN \(perfil/,
  },
  {
    id: "tool:entities?FOUR",
    tool: "entities",
    args: () => ({ query: TERM[4] }),
    own: () => [TERM[4]],
    ownerSees: () => http("owner", "GET", `/api/memory/entities?q=${enc(TERM[4])}`),
    needs: [4],
    reads: /No entity matched\./,
  },
  {
    id: "tool:entities?projeto",
    tool: "entities",
    args: () => ({ kind: "projeto" }),
    ownerSees: () => http("owner", "GET", "/api/memory/entities?kind=projeto"),
    needs: [9],
    reads: /^Zeta Aberta \(projeto, 2 arquivos\)$/,
  },
  {
    id: "tool:entity:ana",
    tool: "entity",
    args: () => ({ name: "Ana Souza" }),
    ownerSees: () => http("owner", "GET", `/api/memory/entities/${enc("perfil:ana souza")}`),
    needs: [4, 8],
    reads: /^Ana Souza \(perfil\)/,
  },
  {
    id: "tool:entity:6",
    error: true,
    tool: "entity",
    args: () => ({ name: word(6) }),
    own: () => [word(6)],
    ownerSees: () => http("owner", "GET", `/api/memory/entities?q=${enc(word(6))}`),
    needs: [6],
    reads: /Entity not found/,
  },
  {
    id: "tool:entity:9",
    error: true,
    tool: "entity",
    args: () => ({ name: word(9) }),
    own: () => [word(9)],
    ownerSees: () => http("owner", "GET", `/api/memory/entities?q=${enc(word(9))}`),
    needs: [9],
    reads: /Entity not found/,
  },
  {
    id: "tool:entity:FOUR",
    error: true,
    tool: "entity",
    args: () => ({ name: TERM[4] }),
    own: () => [TERM[4]],
    ownerSees: () => http("owner", "GET", `/api/memory/entities?q=${enc(TERM[4])}`),
    needs: [4],
    reads: /Entity not found/,
  },
  {
    id: "tool:entity:key",
    error: true,
    tool: "entity",
    args: () => ({ key: `termo:${fold(TERM[12]).trim()}` }),
    own: () => [`termo:${fold(TERM[12]).trim()}`],
    ownerSees: () => http("owner", "GET", `/api/memory/entities?q=${enc(TERM[12])}`),
    needs: [8],
    reads: /Entity not found/,
  },
  {
    id: "tool:summary:context",
    error: true,
    tool: "summary",
    args: () => ({ context: word(7).toLowerCase() }),
    own: () => [word(7).toLowerCase()],
    ownerSees: () => http("owner", "GET", `/api/memory/summaries/context/${enc(word(7).toLowerCase())}`),
    needs: [7],
    reads: /No context is named/,
  },
  {
    id: "tool:summary:area-hidden",
    error: true,
    tool: "summary",
    args: () => ({ area: word(13) }),
    own: () => [word(13)],
    ownerSees: () => http("owner", "GET", `/api/memory/summaries/area/${enc(word(13))}`),
    needs: [13],
    reads: /No area is named/,
  },
  {
    id: "tool:summary:area",
    tool: "summary",
    args: () => ({ area: "Projetos" }),
    ownerSees: () => http("owner", "GET", "/api/memory/summaries/area/Projetos"),
    needs: [16],
    // agents read the note hidden from devices only: its paragraph is in the answer, and the stale line
    reads: /Carla Dias apareceu no plano\.[\s\S]*Beto Sigiloso/,
  },
  {
    id: "tool:summary:failed",
    tool: "summary",
    args: () => ({ context: "ctx-falha" }),
    ownerSees: () => http("owner", "GET", "/api/memory/summaries/context/ctx-falha"),
    needs: [5],
    reads: /\S/,
  },
  {
    id: "tool:search",
    tool: "search",
    args: () => ({ query: "segredo" }),
    own: () => ["segredo"],
    ownerSees: () => http("owner", "GET", "/api/memory/search?q=segredo&limit=20"),
    needs: [5, 15],
    reads: /No file matched\./,
  },
  {
    id: "tool:search:Carla",
    tool: "search",
    args: () => ({ query: "Carla" }),
    own: () => ["Carla"],
    ownerSees: () => http("owner", "GET", "/api/memory/search?q=Carla&limit=20"),
    needs: [],
    reads: /vis\.md/,
  },
  {
    id: "tool:links",
    tool: "links",
    args: () => ({ path: path.join(w.notas, "a.md") }),
    own: () => [path.join(w.notas, "a.md")],
    ownerSees: () => http("owner", "GET", `/api/memory/links?p=${enc(path.join(w.notas, "a.md"))}`),
    needs: [5],
    reads: /Backlinks:/,
  },
  {
    id: "tool:recall",
    tool: "recall",
    args: () => ({ question: "Ana Souza Zeta Aberta segredo Visita" }),
    own: () => ["Ana Souza Zeta Aberta segredo Visita"],
    ownerSees: () =>
      http(
        "owner",
        "GET",
        "/api/memory/recall?q=Ana%20Souza%20Zeta%20Aberta%20segredo%20Visita&record=false",
      ),
    needs: [15],
    reads: /Ana Souza|Zeta Aberta/,
  },
  {
    id: "tool:note_read",
    error: true,
    tool: "note_read",
    args: () => ({ path: path.join(w.notas, word(5), "n1.md") }),
    own: () => [path.join(w.notas, word(5), "n1.md")],
    ownerSees: () => http("owner", "GET", `/api/memory/note?p=${enc(path.join(w.notas, word(5), "n1.md"))}`),
    needs: [1, 2, 3, 4, 9, 11, 15],
    reads: /GET \/api\/v1\/memory\/note/,
  },
  {
    id: "tool:note_read:open",
    tool: "note_read",
    args: () => ({ path: path.join(w.notas, "a.md") }),
    own: () => [path.join(w.notas, "a.md")],
    ownerSees: () => http("owner", "GET", `/api/memory/note?p=${enc(path.join(w.notas, "a.md"))}`),
    needs: [],
    reads: /Zeta Aberta/,
  },
];

/**
 * The fields of every answer of the feature a device, a run's `rc_` or `mcp` can be told, each mapped to the cells that
 * cover it (an id of `ROUTES` or `TOOLS`): a field with no cell, or a cell that does not exist, fails the test.
 */
const FIELDS: Array<[string, string[]]> = [
  ["entity list: items[].key", ["entities", "entities?kind=termo", "tool:entities"]],
  ["entity list: items[].kind", ["entities", "entities?kind=projeto"]],
  ["entity list: items[].name", ["entities", "entities?q=canary", "tool:entities"]],
  ["entity list: items[].aliases", ["entities", "entities?q=FOUR", "tool:entities?FOUR"]],
  ["entity list: items[].files, items[].mentions", ["entities", "entities?file"]],
  ["entity list: total", ["entities", "entities?q=FOUR"]],
  [
    "entity list: q / query match",
    ["entities?q=canary", "entities?q=FOUR", "tool:entities?canary", "tool:entities?FOUR"],
  ],
  ["entity list and detail: context input", ["entities?context", "entity:key?context"]],
  ["entity list: file input", ["entities?file"]],
  ["entity list: kind, limit, offset", ["entities?kind=termo", "entities?kind=projeto"]],
  ["entity detail: key, kind, name, aliases", ["entity:key", "tool:entity:ana"]],
  ["entity detail: home.fileId, home.path", ["entity:key"]],
  ["entity detail: mentions[].fileId, path, line, proof", ["entity:key", "tool:entity:ana"]],
  ["entity detail: mentions[].name", ["entity:key", "tool:entity:6"]],
  ["entity detail: mentions[].excerpt", ["entity:key", "tool:entity:ana"]],
  ["entity detail: related[]", ["entity:key", "tool:entity:ana"]],
  ["entity detail: duplicates[]", ["entity:key"]],
  ["entity detail: corrections[].names", ["entity:key"]],
  ["entity detail: corrections[].name", ["entity:key", "tool:entity:key"]],
  ["entity detail: corrections[].id, action, createdAt, undoneAt", ["entity:key"]],
  ["entities routes: error bodies", ["entity:key", "entities?context", "entity:key?context"]],
  [
    "MCP entities: line name (kind, n arquivos)",
    ["tool:entities", "tool:entities?canary", "tool:entities?projeto"],
  ],
  [
    "MCP entity: name, kind, aliases, mentions, related",
    ["tool:entity:ana", "tool:entity:6", "tool:entity:9", "tool:entity:FOUR", "tool:entity:key"],
  ],
  [
    "MCP summary: state line, paragraphs, citations",
    ["tool:summary:area", "tool:summary:context", "tool:summary:area-hidden", "tool:summary:failed"],
  ],
  ["summaries: scope.kind, scope.id, scope.name", ["summaries", "summary:context", "summary:area-hidden"]],
  ["summaries: state", ["summaries", "summary:area"]],
  ["summaries: changes, generatedAt", ["summaries", "summary:area"]],
  ["summaries: running", ["summaries", "summary:area"]],
  ["summaries: lastError", ["summary:failed", "summaries", "tool:summary:failed"]],
  ["summaries: paragraphs[] text and citations", ["summary:area", "tool:summary:area"]],
  ["summaries: sources[]", ["summary:area"]],
  ["summaries: run.id, provider, startedAt, finishedAt", ["summary:area"]],
  ["run record: request.inputs.known", ["runs:batch", "runs:batch2"]],
  [
    "run record: request.inputs.sources, files, artifacts, cwd, promptSummary",
    ["runs", "runs:batch", "runs:summary", "runs:failed"],
  ],
  ["run events: RunEvent frames", ["runs:summary", "runs:batch", "stream:summary", "stream:batch"]],
  ["artifact: summary.json content", ["artifact:summary", "artifact:failed"]],
  ["artifact: entities.json content", ["artifact:entities"]],
  ["artifact lists: path, runId, skillSlug, title, folder", ["artifacts/recent", "artifacts/list"]],
  ["settings: areas[]", ["settings"]],
  ["contexts: name, id, paths", ["contexts"]],
  ["recall: answerContext[] passages and graph", ["recall", "tool:recall"]],
  [
    "search, links and note: the existing filters",
    [
      "search:Visita",
      "search:segredo",
      "links:a",
      "links:hidden",
      "note:hidden",
      "tool:search",
      "tool:search:Carla",
      "tool:links",
      "tool:note_read",
      "tool:note_read:open",
    ],
  ],
  [
    "owner-only writes: every field",
    ["suggestions", "suggestions:start", "corrections:write", "summaries:start"],
  ],
  ["notifications and events about a run", ["notifications", "runs:summary"]],
  ["openapi document", ["openapi"]],
  ["logs", ["logs"]],
  ["agents usage: calls, paths", ["usage"]],
];

/** What of a request an answer echoes: a path, an encoded path or a run id (a word the owner must still find is no echo). */
const isEcho = (piece: string) => /[\\/]|%2F|^[0-9a-f-]{36}$/i.test(piece);

/** The statuses a cell expects for `who`: its own entry, else `200`. */
const expected = (cell: Cell, who: Who) => cell.status?.[who] ?? 200;
const titled = (cell: Cell, who: Who) => {
  const status = expected(cell, who);
  return `${who} · ${cell.title}${status === 403 ? " · 403 by route" : status === 404 ? " · 404 by design" : ""}`;
};

describe("C160 the owner's control run finds the sentinels it should", () => {
  it("C160 owner: the entities, their detail, the summaries, the contexts, the links and the batch's inputs hold the sentinels the owner may read", async () => {
    const list = await http("owner", "GET", "/api/memory/entities?limit=200");
    const names = list.body.items.map((e: Json) => e.name as string);
    // the rename is the visible entity's name, the adds and the linked title entities of their own
    expect(names).toEqual(expect.arrayContaining([word(8), word(9), word(1), word(6), TERM[16], TERM[17]]));
    expect(found(list.text)).toEqual(expect.arrayContaining([1, 4, 6, 8, 9, 10, 11, 16, 17]));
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
  });
});

describe("C160 the readable control and the sentinels the owner can reach", () => {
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

  it("C160 every planted sentinel is reachable by the owner, so none is planted where nothing could ever show it", async () => {
    const seen = new Set<number>();
    for (const cell of ROUTES) {
      if (cell.write) continue;
      for (const n of found((await cell.call("owner")).text)) seen.add(n);
    }
    expect(SENTINELS.filter((n) => !seen.has(n)).map(label)).toEqual([]);
  });
});

describe("C160 the cells are not vacuous", () => {
  it("C160 the owner is answered 200 by every route cell that is not a write, so a mistyped route cannot make a cell pass", async () => {
    for (const cell of ROUTES) {
      if (cell.write) continue;
      const got = await cell.call("owner");
      // the logs route is no route: the owner is told so too
      expect(got.status, cell.title).toBe(cell.id === "logs" ? 404 : 200);
    }
  });

  it("C160 a non-owner reads what it may: the entity list, a visible entity's detail, the open note, and is refused the owner's suggestions", async () => {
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
  });
});

describe("C160 no sentinel in any route's answer, by audience", () => {
  for (const cell of ROUTES)
    for (const who of AUDIENCES)
      it(`C160 ${titled(cell, who)}`, async () => {
        const got = await cell.call(who);
        expect(got.status, `${who} ${cell.title}`).toBe(expected(cell, who));
        const leaked = found(got.text, cell.own?.() ?? [], who).filter(
          (n) => !(cell.allow ?? []).includes(n),
        );
        expect(leaked.map(label), `${who} ${cell.title} ${got.status}`).toEqual([]);
      });
});

describe("C160 no sentinel in any tool's answer, for the principal mcp", () => {
  for (const cell of TOOLS)
    it(`C160 mcp · ${cell.tool} ${JSON.stringify(cell.id.replace(/^tool:/, ""))}`, async () => {
      const got = await tools(cell.tool, cell.args());
      expect(found(got.text, cell.own?.() ?? [], "mcp").map(label), got.text.slice(0, 300)).toEqual([]);
    });
});

describe("C162 the cells hold what the owner and the audience must still read", () => {
  for (const cell of TOOLS)
    it(`C162 owner control · ${cell.tool} ${JSON.stringify(cell.id.replace(/^tool:/, ""))} finds its sentinels, and mcp reads what it may`, async () => {
      const owner = await cell.ownerSees();
      expect(owner.status, cell.id).toBe(200);
      const seen = found(owner.text, (cell.own?.() ?? []).filter(isEcho));
      for (const n of cell.needs) expect(seen, `${cell.id} owner finds ${label(n)}`).toContain(n);
      if (cell.reads) {
        const got = await tools(cell.tool, cell.args());
        expect(got.text, cell.id).toMatch(cell.reads);
      }
    });

  for (const cell of ROUTES.filter((c) => !c.write && c.owner !== "any"))
    it(`C162 owner control · ${cell.title} finds ${cell.owner === "any" ? "an answer" : (cell.owner as number[]).map(word).join(", ")}`, async () => {
      const owner = await cell.call("owner");
      const seen = found(owner.text, (cell.own?.() ?? []).filter(isEcho));
      for (const n of cell.owner as number[])
        expect(seen, `${cell.title} owner finds ${label(n)}`).toContain(n);
    });

  it("C162 a cell that is 403 by route says so in its title, and the route answers the same 403 to the owner's credential kind", async () => {
    for (const cell of ROUTES)
      for (const who of AUDIENCES) {
        const status = expected(cell, who);
        expect(titled(cell, who).includes("403 by route"), `${who} ${cell.id}`).toBe(status === 403);
        if (status === 403 && !cell.write) {
          const got = await cell.call(who);
          expect(got.status, `${who} ${cell.id}`).toBe(403);
        }
      }
  });
});

describe("C162 presence as well as absence: what is listed, not only what is said", () => {
  const listed = async (who: Who | "owner", q: string) => {
    const res = await http(who, "GET", `/api/memory/entities?${q === "" ? "" : `q=${enc(q)}&`}limit=200`);
    return { total: res.body.total as number, names: res.body.items.map((e: Json) => e.name as string) };
  };
  /** Hidden from all three: a search for the name lists nothing for them and something for the owner. */
  const HIDDEN_QUERIES = [1, 4, 6, 9, 11, 12];

  for (const n of HIDDEN_QUERIES)
    it(`C162 a search for ${nameOf(n)} (${SOURCES[n]![0]}) lists nothing for a device, a run's rc_ and mcp, and the owner finds it`, async () => {
      expect((await listed("owner", nameOf(n))).total, "owner").toBeGreaterThan(0);
      for (const who of AUDIENCES) expect((await listed(who, nameOf(n))).total, who).toBe(0);
      // and the tool says so for mcp
      expect((await tools("entities", { query: nameOf(n) })).text).toBe("No entity matched.");
    });

  it("C162 a search for the profile of a folder hidden from devices only: a device lists nothing, a run's rc_ and mcp list it, as the owner does", async () => {
    expect((await listed("owner", TERM[16])).names).toEqual([TERM[16]]);
    expect((await listed("device", TERM[16])).total).toBe(0);
    for (const who of ["run", "mcp"] as const)
      expect((await listed(who, TERM[16])).names, who).toEqual([TERM[16]]);
    expect((await tools("entities", { query: TERM[16] })).text).toMatch(
      /^ZZ CANARY SIXTEEN \(perfil, 1 arquivos\)/,
    );
  });

  it("C162 a search for the profile of a folder hidden from agents only: a run's rc_ and mcp list nothing, a device lists it, as the owner does", async () => {
    expect((await listed("owner", TERM[17])).names).toEqual([TERM[17]]);
    expect((await listed("device", TERM[17])).names).toEqual([TERM[17]]);
    for (const who of ["run", "mcp"] as const) expect((await listed(who, TERM[17])).total, who).toBe(0);
    expect((await tools("entities", { query: TERM[17] })).text).toBe("No entity matched.");
  });

  it("C162 the entities each audience lists are exactly the ones it reads: Ana Souza, the readable add and the alias, and the profile of the folder it reads", async () => {
    const names = async (who: Who) => (await listed(who, "")).names.sort();
    const common = ["Ana Souza", "aberta"];
    expect(await names("device")).toEqual(expect.arrayContaining([...common, TERM[17]]));
    expect(await names("device")).not.toContain(TERM[16]);
    for (const who of ["run", "mcp"] as const) {
      expect(await names(who)).toEqual(expect.arrayContaining([...common, TERM[16]]));
      expect(await names(who)).not.toContain(TERM[17]);
    }
  });
});

describe("C162 the summary and the suggestion cells are not empty", () => {
  it("C162 the accepted summary of the area is stale with a paragraph, a source, a change and a run for a device (the paragraph of the file hidden from devices is dropped), and holds both paragraphs for mcp", async () => {
    const owner = await http("owner", "GET", "/api/memory/summaries/area/Projetos");
    expect(owner.body.state).toBe("stale");
    expect(owner.body.paragraphs.map((p: Json) => p.text)).toEqual([
      "Carla Dias apareceu no plano.",
      `${TERM[16]} fechou o trato com Beto Sigiloso.`,
    ]);
    const device = await http("device", "GET", "/api/memory/summaries/area/Projetos");
    expect(device.body.state).toBe("stale");
    expect(device.body.paragraphs.map((p: Json) => p.text)).toEqual(["Carla Dias apareceu no plano."]);
    expect(device.body.sources.map((s: Json) => path.basename(s.path)).sort()).toEqual(["f1.md", "vis.md"]);
    expect(device.body.changes).toEqual({ changed: 1, removed: 0, added: 1 });
    // the run read a file hidden from devices: the device is told of no run of it (C165)
    expect("run" in device.body).toBe(false);
    const mcp = await http("mcp", "GET", "/api/memory/summaries/area/Projetos");
    expect(mcp.body.run.id).toBe(summaryRun);
    expect(mcp.body.paragraphs).toHaveLength(2);
    expect(mcp.body.sources.map((s: Json) => path.basename(s.path)).sort()).toEqual([
      "d1.md",
      "f1.md",
      "vis.md",
    ]);
  });

  it("C162 the failed summary of the context: the owner reads the real reason with the hidden path, a device and mcp the redacted one", async () => {
    const owner = await http("owner", "GET", "/api/memory/summaries/context/ctx-falha");
    expect(owner.body.lastError).toContain(path.join(dirs.hidden, "n1.md"));
    for (const who of ["device", "mcp"] as const) {
      const got = await http(who, "GET", "/api/memory/summaries/context/ctx-falha");
      expect(got.body.lastError, who).toBe("O último resumo cita um arquivo que não pode ser mostrado aqui.");
    }
  });

  it("C162 the batch lists a pending suggestion for the owner, and the files and known of its run are the owner's and the provider's, not a device's", async () => {
    const owner = await http("owner", "GET", "/api/memory/entities/suggestions");
    expect(owner.body.items.map((s: Json) => s.name)).toEqual(["Carla Dias"]);
    const first = JSON.parse(
      fs.readFileSync(path.join(w.ctx.paths.artifacts, batchRun, "entities.json"), "utf8"),
    );
    expect(first.suggestions.map((s: Json) => s.name).sort()).toEqual(["Beto Sigiloso", "Carla Dias"]);
    const record = w.ctx.runs.get(batchRun)!.request as { inputs: { files: string; known: string } };
    expect(record.inputs.files.split("\n")[0]).toBe(path.join(dirs.proj, "vis.md"));
    expect(record.inputs.files.split("\n")).toContain(path.join(dirs.dev, "d1.md"));
    expect(record.inputs.known).toContain(fold(word(14)).trim());
    // a device is told of neither the run nor its files: the readable file was the first line
    expect((await http("device", "GET", `/api/runs/${batchRun}`)).status).toBe(404);
    expect((await http("device", "GET", art(batchRun, "entities.json"))).status).toBe(404);
  });
});

describe("C162 the fields of every answer are mapped to the cells that cover them", () => {
  const ids = new Set([...ROUTES.map((c) => c.id), ...TOOLS.map((c) => c.id)]);

  it("C162 the table lists at least the 40 fields of the round 4 table, each with at least one cell, and every cell it names exists", () => {
    expect(FIELDS.length).toBeGreaterThanOrEqual(40);
    expect(new Set(FIELDS.map(([field]) => field)).size).toBe(FIELDS.length);
    const unmapped = FIELDS.filter(([, cells]) => cells.length === 0).map(([field]) => field);
    expect(unmapped).toEqual([]);
    const unknown = FIELDS.flatMap(([field, cells]) =>
      cells.filter((id) => !ids.has(id)).map((id) => `${field} -> ${id}`),
    );
    expect(unknown).toEqual([]);
  });

  it("C162 every cell covers a field, so no cell runs for nothing, and each audience has all of them", () => {
    const covered = new Set(FIELDS.flatMap(([, cells]) => cells));
    expect([...ids].filter((id) => !covered.has(id))).toEqual([]);
    // 3 audiences x the route cells, plus the tools: well over the 3 x 12 the check asks
    expect(ROUTES.length * AUDIENCES.length + TOOLS.length).toBeGreaterThanOrEqual(36);
  });
});

describe("C164 the batch's known input reaches a device redacted", () => {
  it("C164 the second batch's files are all readable by a device, so the device reads the run: known is empty and no name of it, the rejected norm or the name only the folder hidden from devices holds is in any field; the owner reads the real known", async () => {
    const owner = await http("owner", "GET", `/api/runs/${batchRun2}`);
    const known = owner.body.run.request.inputs.known as string;
    // the known input holds the names a device must not read: the profile of the folder it cannot read and the rejected norm
    expect(known.split("\n")).toEqual(expect.arrayContaining([TERM[16], fold(word(14)).trim()]));
    const device = await http("device", "GET", `/api/runs/${batchRun2}`);
    expect(device.status).toBe(200);
    expect(device.body.run.request.inputs.known).toBe("");
    // the run is really read: its files are there and are readable
    const files = (device.body.run.request.inputs.files as string).split("\n");
    expect(files).toContain(path.join(dirs.proj, "novo.md"));
    expect(files.every((f) => !f.startsWith(dirs.dev) && !f.startsWith(dirs.hidden))).toBe(true);
    for (const line of known.split("\n").filter(Boolean)) expect(device.text, line).not.toContain(line);
    expect(found(device.text, [batchRun2], "device")).toEqual([]);
    for (const who of ["run", "mcp"] as const)
      expect((await http(who, "GET", `/api/runs/${batchRun2}`)).status, who).toBe(403);
  });

  it("C164 the notifications a device is told of: the readable batch's, not the summary run's it is told does not exist; mcp, which reads the folder, is told of both", async () => {
    const titles = async (who: Who | "owner") =>
      ((await http(who, "GET", "/api/notifications")).body.items as Json[]).map((n) => n.title as string);
    expect(await titles("owner")).toEqual(
      expect.arrayContaining(["Lote concluído", `Resumo ${TERM[16]} pronto`]),
    );
    const device = await titles("device");
    expect(device).toContain("Lote concluído");
    expect(device).not.toContain(`Resumo ${TERM[16]} pronto`);
    expect(await titles("mcp")).toEqual(
      expect.arrayContaining(["Lote concluído", `Resumo ${TERM[16]} pronto`]),
    );
  });
});

describe("C165 the summary's run id is not handed to a caller told the run does not exist", () => {
  it("C165 the area's summary read a file hidden from devices: a device is given no run and no id of it anywhere; mcp and the owner are given it", async () => {
    const device = await http("device", "GET", "/api/memory/summaries/area/Projetos");
    expect(device.status).toBe(200);
    expect("run" in device.body).toBe(false);
    expect(device.text).not.toContain(summaryRun);
    expect(device.body.paragraphs.length).toBeGreaterThan(0);
    for (const who of ["mcp", "owner"] as const) {
      const got = await http(who, "GET", "/api/memory/summaries/area/Projetos");
      expect(got.body.run.id, who).toBe(summaryRun);
    }
    expect((await http("device", "GET", `/api/runs/${summaryRun}`)).status).toBe(404);
    expect((await http("run", "GET", "/api/memory/summaries/area/Projetos")).status).toBe(403);
    // the tool carries no run id either way
    expect((await tools("summary", { area: "Projetos" })).text).not.toContain(summaryRun);
  });
});
