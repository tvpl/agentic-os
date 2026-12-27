import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deliverPush } from "../core/src/channels/pushChannel.js";
import { silentRoutineAlerts } from "../core/src/sentinels/silentRoutine.js";
import { triageSentinel } from "../core/src/sentinels/triage.js";
import { detectRepeatedPrompts } from "../core/src/skills/repeatDetector.js";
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

/** What a device's list, its push and `mordomo mcp` were told, as one text. */
const toldOthers = async () =>
  JSON.stringify([await inbox(deviceHeaders), to("https://push.example/device"), await inbox(mcp())]);

describe("S5 rows that quote what is hidden", () => {
  const both = () => access("hide", "hide");

  it("C19 the row of a repeated failure carries no prompt of a hidden run", async () => {
    w.ctx.sentinels.start();
    w.update((s) => (s.sentinels.triage.enabled = false));
    await failIn(closed);
    await failIn(closed);
    both();
    expect(JSON.stringify(await inbox(w.owner()))).toContain("failed 2 times");
    expect(await toldOthers()).not.toContain("ZZSEGREDO plano do cliente failed");
    expect(await toldOthers()).not.toContain("ZZSEGREDO");
    w.ctx.sentinels.stop();
  });

  it("C20 the row of a repeated prompt carries none of a hidden run", async () => {
    await failIn(closed);
    await failIn(closed);
    both();
    sent.length = 0;
    detectRepeatedPrompts({
      db: w.ctx.db,
      getSettings: () => w.ctx.settings(),
      skills: { list: () => [] },
      notifications: w.ctx.notifications,
    });
    await settle();
    expect(JSON.stringify(await inbox(w.owner()))).toContain("skill.repeat");
    expect(await toldOthers()).not.toContain("ZZSEGREDO");
  });

  it("C21 a reminder of a hidden note carries none of its text", async () => {
    await w.index();
    const file = w.ctx.db.prepare("SELECT id FROM files WHERE path LIKE ?").get("%nota.md") as { id: number };
    both();
    w.ctx.notifications.add({
      kind: "reminder",
      tone: "warn",
      title: "Atrasada: ZZSEGREDO",
      messageKey: "reminder.overdue",
      messageParams: { text: "ZZSEGREDO" },
      href: `/brain?sel=${file.id}`,
      dedupeKey: "reminder:overdue:x",
    });
    await settle();
    expect(await toldOthers()).not.toContain("ZZSEGREDO");
  });

  it("C22 the alert of a routine of a hidden folder names neither it nor its summary", async () => {
    w.ctx.routines.save({
      id: "zzrotina",
      name: "ZZSEGREDO rotina",
      prompt: "oi",
      workingDir: closed,
      enabled: false,
      kind: "cron",
      schedule: "0 3 * * *",
    } as never);
    both();
    w.ctx.events.emit("routine.alert", {
      routineId: "zzrotina",
      runId: null,
      summary: "ZZSEGREDO resumo",
      reason: "budget",
      spentUsd: 2,
      budgetUsd: 1,
    });
    await settle();
    expect(JSON.stringify(await inbox(w.owner()))).toContain("ZZSEGREDO rotina");
    expect(await toldOthers()).not.toContain("ZZSEGREDO");
    expect(await toldOthers()).not.toContain("zzrotina");
  });

  it("C25 a finding that quotes a hidden run is not triaged", async () => {
    const hiddenId = await failIn(closed);
    const seenId = await failIn(w.home);
    both();
    w.update((s) => (s.sentinels.triage = { ...s.sentinels.triage, enabled: true, dailyBudgetUsd: 1 }));
    const triage = (runId: string) =>
      triageSentinel(
        {
          db: w.ctx.db,
          bus: w.ctx.events,
          getSettings: () => w.ctx.settings(),
          runs: w.ctx.execution as never,
          notifications: w.ctx.notifications,
          cwd: w.home,
        },
        {
          sentinel: "repeatedFailure",
          messageParams: { runId },
          title: "t",
          body: "b",
          severity: "warn",
          triage: true,
        },
      );
    const before = runCount();
    expect(await triage(hiddenId)).toMatchObject({ skipped: "disabled", runId: null });
    expect(runCount()).toBe(before);
    expect((await triage(seenId)).skipped).not.toBe("disabled");
  });

  it("C26 a row written before rows recorded where their text came from is hidden while a folder is", async () => {
    const old = [
      { kind: "system", dedupeKey: "sentinel:repeatedFailure:2026-12-01:prompt:zz" },
      { kind: "system", dedupeKey: "repeat:abc:2026-W48" },
      { kind: "system", dedupeKey: "sentinel:silentRoutine:2026-12-01:zz" },
      { kind: "routine" },
    ] as const;
    for (const row of old) w.ctx.notifications.add({ ...row, title: "ZZSEGREDO", body: "ZZSEGREDO" });
    both();
    const told = await inbox(deviceHeaders);
    expect(told.items.map((n) => n.title)).toEqual(old.map(() => HIDDEN));
    expect(await toldOthers()).not.toContain("ZZSEGREDO");
    w.update((s) => (s.folderAccess = []));
    expect((await inbox(deviceHeaders)).items.map((n) => n.title)).toEqual(old.map(() => "ZZSEGREDO"));
  });

  it("C27 a triage run and its row are hidden while a folder is, though nothing was hidden when it ran", async () => {
    const run = w.ctx.runs.create({
      origin: "sentinel",
      provider: "claude",
      prompt: "ZZSEGREDO triage",
      request: { version: 1, kind: "system", prompt: "ZZSEGREDO triage", mode: "read_only" },
      cwd: w.home,
      model: null,
      effort: "low",
      mode: "read_only",
      timeoutMs: 60_000,
      profile: "read_only",
      startedBy: null,
    });
    w.ctx.notifications.add({ kind: "system", title: "ZZSEGREDO", runId: run.id });
    both();
    expect((await inbox(deviceHeaders)).items.map((n) => n.title)).toEqual([HIDDEN]);
    expect(await toldOthers()).not.toContain("ZZSEGREDO");
    expect((await w.call("GET", `/api/runs/${run.id}`, undefined, deviceHeaders)).status).toBe(404);
  });

  it("C28 a reminder of a note that is gone is hidden while a folder is", async () => {
    both();
    w.ctx.notifications.add({ kind: "reminder", title: "ZZSEGREDO", href: "/brain?sel=999999" });
    expect((await inbox(deviceHeaders)).items.map((n) => n.title)).toEqual([HIDDEN]);
  });

  it("C29 the stream keeps a visible lastRunId, and says no new title of a hidden conversation", async () => {
    const hiddenSession = w.ctx.runs.get(await failIn(closed))!.sessionId!;
    const seen = w.ctx.runs.get(await failIn(w.home))!;
    const pass = await ticket(w, deviceHeaders, { target: "events" });
    const said = await stream(w, `/api/events?ticket=${pass}`, /"turns":7[^\n]*\n\n/, async () => {
      w.ctx.events.emit("session.updated", { sessionId: hiddenSession, title: "ZZSEGREDO novo" });
      w.ctx.events.emit("session.updated", {
        sessionId: seen.sessionId!,
        lastRunId: seen.id,
        turns: 7,
        costUsd: 0,
      });
    });
    expect(said).toContain("(pasta oculta)");
    expect(said).not.toContain("ZZSEGREDO novo");
    expect(said).toContain(`"lastRunId":"${seen.id}"`);
  });

  it("C30 the silent row of a routine of a hidden folder, and a row of a routine that is gone, name nothing", async () => {
    w.ctx.routines.save({
      id: "zzcalada",
      name: "ZZSEGREDO calada",
      prompt: "oi",
      workingDir: closed,
      enabled: false,
      kind: "cron",
      schedule: "0 3 * * *",
    } as never);
    both();
    const [alert] = silentRoutineAlerts([
      {
        id: "zzcalada",
        name: "ZZSEGREDO calada",
        enabled: true,
        expectedIntervalMs: 60_000,
        lastFiredAt: null,
        createdAt: 0,
      },
    ]);
    w.ctx.events.emit("sentinel.fired", alert!);
    w.ctx.notifications.add({
      kind: "routine",
      title: "ZZSEGREDO sumida",
      messageParams: { routineId: "zzsumida" },
    });
    await settle();
    expect(JSON.stringify(await inbox(w.owner()))).toContain("ZZSEGREDO calada");
    expect((await inbox(deviceHeaders)).items.map((n) => n.title)).toEqual([HIDDEN, HIDDEN]);
    expect(await toldOthers()).not.toContain("ZZSEGREDO");
    expect(await toldOthers()).not.toContain("zzcalada");
  });

  it("C31 the owner's retry of a triage run is hidden while a folder is, as the run it repeats", async () => {
    const sentinel = w.ctx.runs.create({
      origin: "sentinel",
      provider: "claude",
      prompt: "ZZSEGREDO triage",
      request: { version: 1, kind: "system", prompt: "ZZSEGREDO triage", mode: "read_only" },
      cwd: w.home,
      model: null,
      effort: "low",
      mode: "read_only",
      timeoutMs: 60_000,
      profile: "read_only",
      startedBy: null,
    });
    const retried = await act(sentinel.id, "retry", w.owner());
    expect(retried.status, JSON.stringify(retried.body)).toBe(200);
    await w.ctx.execution.wait(retried.body.runId);
    both();
    const seen = await w.call("GET", `/api/runs/${retried.body.runId}`, undefined, deviceHeaders);
    expect(seen.status).toBe(404);
    expect(JSON.stringify((await w.call("GET", "/api/runs", undefined, deviceHeaders)).body)).not.toContain(
      "ZZSEGREDO",
    );
    expect(await toldOthers()).not.toContain("ZZSEGREDO");
  });

  it("C23 mordomo mcp reads no count of an index pass while a folder is hidden from agents", async () => {
    access("hide", "read");
    w.ctx.notifications.add({ kind: "index", title: "Index finished", body: "26 scanned", read: true });
    expect((await inbox(mcp())).items[0]).toMatchObject({ title: "Index finished", body: null });
  });

  it("C24 a replayed conversation that is gone says no title, and no hidden lastRunId", async () => {
    const runId = await failIn(closed);
    const sessionId = w.ctx.runs.get(runId)!.sessionId!;
    w.ctx.db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
    const pass = await ticket(w, deviceHeaders, { target: "events" });
    const said = await stream(
      w,
      `/api/events?ticket=${pass}&since=0`,
      /"session\.updated"[^\n]*\n\n/,
      async () => {
        w.ctx.events.emit("session.updated", { sessionId, lastRunId: runId, turns: 1, costUsd: 0 });
      },
    );
    expect(said).toContain("session.created");
    expect(said).not.toContain("ZZSEGREDO");
    expect(said).not.toContain(runId);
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
    const parent = held(w.home);
    expect((await act(parent.id, "children", deviceHeaders)).status).toBeLessThan(300);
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
