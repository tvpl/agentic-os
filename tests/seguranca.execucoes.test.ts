import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deliverPush } from "../core/src/channels/pushChannel.js";
import { code, runWorld, type Json, type RunWorld } from "./helpers/memoriaWorld.js";
import { stream, ticket } from "./helpers/sse.js";

/** `.specs/features/seguranca-execucoes`: what a paired device and an agent are told, and may do, about what is hidden. */

const sent: Array<{ endpoint: string; payload: Record<string, unknown> }> = [];
vi.mock("../core/src/channels/webpush.js", async (actual) => ({
  ...(await actual<object>()),
  sendWebPush: async (sub: { endpoint: string }, payload: Record<string, unknown>) => {
    sent.push({ endpoint: sub.endpoint, payload });
    return { ok: true };
  },
}));
vi.mock("../core/src/channels/pushEndpoint.js", async (actual) => ({
  ...(await actual<object>()),
  classifyPushEndpoint: async () => ({ verdict: "ok" }),
}));

const SECRET = "ZZSEGREDO plano do cliente";
const HIDDEN = "Hidden notification";
const BODY = "This notice is about a hidden folder. Open MordomoOS on the computer to read it.";

let w: RunWorld;
let closed: string;
let deviceHeaders: Record<string, string>;
let deviceId: string;

const access = (agents: "read" | "hide", devices: "read" | "hide") =>
  w.update((s) => {
    s.folderAccess = [{ path: closed, agents, devices }];
    s.channels.push.enabled = true;
    s.channels.push.minTone = "info";
  });
const mcp = () => ({ ...w.owner(), "x-mordomo-as": "mcp", "x-mordomo-client": "test" });
const subscribe = (endpoint: string, device: string | null) =>
  w.ctx.push.upsert({ endpoint, keys: { p256dh: "p", auth: "a" } }, null, device);
const to = (endpoint: string) => sent.filter((s) => s.endpoint === endpoint).map((s) => s.payload);
const settle = () => new Promise((r) => setTimeout(r, 50));
const runCount = () => (w.ctx.db.prepare("SELECT COUNT(*) c FROM runs").get() as { c: number }).c;

/** The owner's prompt run that fails in `cwd`, which leaves one inbox row about it. */
async function failIn(cwd: string): Promise<string> {
  w.failing(true);
  const r = await w.call("POST", "/api/runs", { prompt: SECRET, cwd, mode: "read_only" });
  await w.ctx.execution.wait(r.body.runId);
  w.failing(false);
  await settle();
  return r.body.runId;
}
const inbox = async (headers: Record<string, string>) =>
  (await w.call("GET", "/api/notifications", undefined, headers)).body as { items: Json[]; unread: number };
/** A row the recorder did not write, so that its text is the test's. */
const row = (body: string) =>
  w.ctx.notifications.add({ kind: "system", tone: "danger", title: "Note", body } as never);

beforeEach(async () => {
  sent.length = 0;
  w = await runWorld("mordomo-segexec-");
  closed = w.indexedRoot("escondida");
  w.put(path.join(closed, "nota.md"), "# nota\n");
  access("read", "hide");
  deviceHeaders = w.device(["monitor", "content", "run", "approve"]);
  deviceId = w.ctx.devices.list()[0]!.id;
  subscribe("https://push.example/device", deviceId);
  subscribe("https://push.example/owner", null);
});
afterEach(async () => {
  await w.close();
});

describe("S1 push", () => {
  it("C1 a failure in a hidden folder reaches the device as a notice with no content", async () => {
    const runId = await failIn(closed);
    expect(to("https://push.example/device")).toEqual([
      expect.objectContaining({ title: HIDDEN, body: BODY, href: "/" }),
    ]);
    const said = JSON.stringify(to("https://push.example/device"));
    expect(said).not.toContain("ZZSEGREDO");
    expect(said).not.toContain(runId);
  });

  it("C2 a visible row that cites a hidden file reaches the device with the path written over", async () => {
    const file = path.join(closed, "nota.md");
    row(`see ${file} now`);
    await settle();
    const [said] = to("https://push.example/device");
    expect(said!.body).toBe("see (pasta oculta) now");
  });

  it("C3 the owner's subscription receives the whole row", async () => {
    const runId = await failIn(closed);
    expect(to("https://push.example/owner")).toEqual([
      expect.objectContaining({ title: "Run failed", body: SECRET, href: `/runs/${runId}` }),
    ]);
  });

  it("C4 with no judge, or one that throws, only the owner's subscription is sent to", async () => {
    const record = row("plain");
    await settle();
    for (const forDevice of [
      undefined,
      () => {
        throw new Error("boom");
      },
    ]) {
      sent.length = 0;
      await deliverPush(
        { getSettings: () => w.ctx.settings(), store: w.ctx.push, ...(forDevice ? { forDevice } : {}) },
        record,
      );
      expect(sent.map((s) => s.endpoint)).toEqual(["https://push.example/owner"]);
    }
  });

  it("C5 a revoked device is sent nothing", async () => {
    w.ctx.devices.revoke(deviceId);
    row("after");
    await settle();
    expect(to("https://push.example/device")).toEqual([]);
    expect(to("https://push.example/owner")).toHaveLength(1);
  });
});

describe("S2 inbox", () => {
  const notice = (of: Json) => ({
    id: of.id,
    kind: of.kind,
    tone: of.tone,
    ts: of.ts,
    read: of.read,
    title: HIDDEN,
    body: BODY,
    messageKey: "notification.hidden",
    messageParams: null,
    href: null,
    approvalId: null,
    runId: null,
    dedupeKey: null,
  });

  it("C6 the device's list carries the hidden row as a notice, and counts it", async () => {
    await failIn(closed);
    const [whole] = (await inbox(w.owner())).items;
    const told = await inbox(deviceHeaders);
    expect(told).toEqual({ items: [notice(whole)], unread: 1 });
  });

  it("C7 mordomo mcp is told of a row of a folder hidden from agents as a notice", async () => {
    await failIn(closed);
    access("hide", "read");
    const told = await inbox(mcp());
    expect(told.items.map((n) => n.title)).toEqual([HIDDEN]);
    expect(JSON.stringify(told)).not.toContain("ZZSEGREDO");
  });

  it("C8 a path hidden from agents is written over in a visible row mcp reads", async () => {
    access("hide", "read");
    row(`see ${path.join(closed, "nota.md")} now`);
    expect((await inbox(mcp())).items[0].body).toBe("see (pasta oculta) now");
  });

  it("C9 the owner reads the hidden row whole", async () => {
    const runId = await failIn(closed);
    access("hide", "hide");
    expect((await inbox(w.owner())).items[0]).toMatchObject({ runId, body: SECRET, title: "Run failed" });
  });

  it("C10 the device's event stream announces a hidden row with the notice", async () => {
    const pass = await ticket(w, deviceHeaders, { target: "events" });
    let runId = "";
    const said = await stream(
      w,
      `/api/events?ticket=${pass}`,
      /"notification\.created"[^\n]*\n\n/,
      async () => {
        runId = await failIn(closed);
      },
    );
    const line = said.split("\n").find((l) => l.startsWith("data:") && l.includes("notification.created"))!;
    const data = JSON.parse(line.slice(5)) as { payload: Json };
    expect(data.payload).toMatchObject({ title: HIDDEN, body: BODY, runId: null, href: null });
    expect(said).not.toContain("ZZSEGREDO");
    expect(line).not.toContain(runId);
  });
});

describe("S2 events of a conversation", () => {
  it("C17 the device's stream names no prompt of a conversation in a hidden folder", async () => {
    const pass = await ticket(w, deviceHeaders, { target: "events" });
    const said = await stream(
      w,
      `/api/events?ticket=${pass}`,
      /"notification\.created"[^\n]*\n\n/,
      async () => {
        await failIn(closed);
      },
    );
    const line = said.split("\n").find((l) => l.startsWith("data:") && l.includes("session.created"))!;
    expect((JSON.parse(line.slice(5)) as { payload: Json }).payload.title).toBe("(pasta oculta)");
    expect(said).not.toContain("ZZSEGREDO");
  });
});

/** A run whose folder a device may read and whose input is a file hidden from it. */
async function hiddenByInput(): Promise<string> {
  const started = w.ctx.execution.startSkill({
    slug: "recall",
    inputs: { question: path.join(closed, "nota.md") },
    startedBy: "owner",
  } as never);
  await w.ctx.execution.wait(started.runId!);
  return started.runId!;
}
const held = (cwd: string) =>
  w.ctx.runs.create({
    origin: "manual",
    provider: "claude",
    prompt: "held",
    request: { version: 1, kind: "prompt", prompt: "held", mode: "read_only" },
    cwd,
    model: null,
    effort: "default",
    mode: "read_only",
    timeoutMs: 60_000,
    profile: "read_only",
    startedBy: "owner",
  });
const act = (runId: string, action: "cancel" | "retry" | "children", headers: Record<string, string>) =>
  w.call(
    "POST",
    `/api/runs/${runId}/${action}`,
    action === "retry"
      ? { submissionId: crypto.randomUUID() }
      : action === "children"
        ? { prompts: ["oi"], mode: "read_only" }
        : {},
    headers,
  );

describe("S3 actions", () => {
  it("C12 a device cannot cancel a run it is told nothing of, and is told why", async () => {
    const run = held(closed);
    expect(code(await act(run.id, "cancel", deviceHeaders))).toEqual([403, "folder_hidden"]);
    expect(w.ctx.runs.get(run.id)!.status).toBe(run.status);
  });

  it("C13 a device cannot retry nor fan out a run whose input is hidden from it", async () => {
    const runId = await hiddenByInput();
    const before = runCount();
    expect(code(await act(runId, "retry", deviceHeaders))).toEqual([403, "folder_hidden"]);
    expect(code(await act(runId, "children", deviceHeaders))).toEqual([403, "folder_hidden"]);
    expect(runCount()).toBe(before);
  });

  it("C14 the owner acts on the hidden runs, and the device on a visible one", async () => {
    const hidden = await hiddenByInput();
    expect((await act(hidden, "retry", w.owner())).status).toBe(200);
    expect((await act(held(closed).id, "cancel", w.owner())).status).toBe(200);
    expect((await act(held(w.home).id, "cancel", deviceHeaders)).status).toBe(200);
    const visible = w.ctx.execution.startSkill({
      slug: "recall",
      inputs: { question: "nada" },
      startedBy: "owner",
    } as never);
    await w.ctx.execution.wait(visible.runId!);
    expect((await act(visible.runId!, "retry", deviceHeaders)).status).toBe(200);
  });
});

describe("S4 journal", () => {
  const day = () => path.join(w.memory, "journal");
  const append = () =>
    w.call("POST", "/api/memory/journal/append", { text: "linha do mcp", author: "agent" }, mcp());
  const journalAccess = (agents: "hide" | "read" | "write") =>
    w.update((s) => {
      s.folderAccess = agents === "write" ? [] : [{ path: day(), agents, devices: "read" }];
    });
  const written = async () => (await w.call("GET", "/api/memory/journal")).body.content as string;

  it("C15 mcp writes no journal hidden from agents, nor a read-only one", async () => {
    const before = await written();
    journalAccess("hide");
    expect(code(await append())).toEqual([403, "folder_hidden"]);
    journalAccess("read");
    expect(code(await append())).toEqual([403, "folder_read_only"]);
    journalAccess("write");
    expect(await written()).toBe(before);
  });

  it("C16 mcp writes a journal agents may write", async () => {
    journalAccess("write");
    expect((await append()).status).toBe(200);
    expect(await written()).toContain("linha do mcp");
  });
});
