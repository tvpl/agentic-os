# Segurança das execuções e avisos verification

**Verdict**: FAIL
**Profile**: standard
**Diff range**: 748c802..540a2b8
**Round**: 1 - full
**Verifier**: independent sub-agent (author != verifier)

All 18 checks prove what they claim. The verdict is FAIL because hidden text still reaches a paired device and
`mordomo mcp` through rows the checks never cover, one acceptance criterion is unmet for the agents' audience, another
fails open on replay, and one mutant survived. Verified at `540a2b8`.

## Checks

Proofs: `npx vitest run tests/seguranca.execucoes.test.ts tests/memoria.access-round2.test.ts -t "C([1-9]|1[0-7]) |C176 "`
(17 tests, each listed as passed) and `npm run test -w apps/command-centre -- src/hooks/notificationHidden.test.ts -t "C11 "`
(1 passed). `T` = `tests/seguranca.execucoes.test.ts`.

| Check | Claim                                                 | Proof run   | Evidence                                                                                                                              | Result |
| ----- | ----------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| C1    | device push of a hidden failure has no content        | C1 passed   | T:77 `toEqual([objectContaining({title: HIDDEN, body: BODY, href: "/"})])`, T:81-82 `not.toContain("ZZSEGREDO" / runId)`              | PASS   |
| C2    | cited hidden path written over in push                | C2 passed   | T:90 `expect(said!.body).toBe("see (pasta oculta) now")`                                                                              | PASS   |
| C3    | owner push is the whole row                           | C3 passed   | T:95 `objectContaining({title: "Run failed", body: SECRET, href: /runs/<id>})`                                                        | PASS   |
| C4    | no judge or a throwing one: only the owner is sent to | C4 passed   | T:114 `toEqual(["https://push.example/owner"])`                                                                                       | PASS   |
| C5    | revoked device is sent nothing                        | C5 passed   | T:122-123 `toEqual([])`, owner `toHaveLength(1)`                                                                                      | PASS   |
| C6    | device list carries the notice and counts it          | C6 passed   | T:148 `toEqual({ items: [notice(whole)], unread: 1 })`                                                                                | PASS   |
| C7    | mcp gets the notice, no prompt text                   | C7 passed   | T:155-156 titles `[HIDDEN]`, `not.toContain("ZZSEGREDO")`                                                                             | PASS   |
| C8    | mcp reads the path written over                       | C8 passed   | T:162 `toBe("see (pasta oculta) now")`                                                                                                | PASS   |
| C9    | owner reads the row whole                             | C9 passed   | T:168 `toMatchObject({ runId, body: SECRET, title: "Run failed" })`                                                                   | PASS   |
| C10   | device stream carries the notice                      | C10 passed  | T:184-186 `toMatchObject({title, body, runId: null, href: null})`, no prompt, no run id on the line                                   | PASS   |
| C11   | pt-BR and en text of the notice                       | C11 passed  | `apps/command-centre/src/hooks/notificationHidden.test.ts:11-15` `toEqual({title: "Aviso oculto", ...})`, en `toEqual({title, body})` | PASS   |
| C12   | cancel is 403 folder_hidden, status unchanged         | C12 passed  | T:246-247 `toEqual([403, "folder_hidden"])`, `toBe(run.status)`                                                                       | PASS   |
| C13   | retry and children are 403, no run created            | C13 passed  | T:253-255 both `[403, "folder_hidden"]`, `runCount()).toBe(before)`                                                                   | PASS   |
| C14   | owner acts on hidden, device on visible               | C14 passed  | T:260-269 `.status).toBe(200)` (no `children` success here, see Coverage)                                                             | PASS   |
| C15   | mcp journal refused, file unchanged                   | C15 passed  | T:286-290 `[403,"folder_hidden"]`, `[403,"folder_read_only"]`, `toBe(before)`                                                         | PASS   |
| C16   | mcp writes a writable journal                         | C16 passed  | T:295-296 `toBe(200)`, `toContain("linha do mcp")`                                                                                    | PASS   |
| C17   | session.created title written over                    | C17 passed  | T:202-203 `toBe("(pasta oculta)")`, `not.toContain("ZZSEGREDO")`                                                                      | PASS   |
| C18   | device reads the index row without body and params    | C176 passed | `tests/memoria.access-round2.test.ts:454-457` `passes.length > 0`, `toMatchObject({ body: null, messageParams: null })`               | PASS   |

Precision: `checks.md` cites "AC 18" (C17) and "AC 19" (C18); `plan.md` has neither. It numbers 12 and 13 twice (S2 and S3).

## Coverage

| Set (size)                                                                                                                     | Recomputed from          | Member -> proof                                     | Unproven                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------------ | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| channels to a non-owner (4)                                                                                                    | plan Flow, code          | push C1 · device list C6 · mcp list C7 · stream C10 | -                                                                                                                 |
| inbox row producers (`recorder.ts`, `repeatDetector.ts`, `reminders.ts`, `triage.ts`, `consolidationHook.ts`) under AC 1, 6, 7 | `rg "notifications.add"` | run failure C1, C6, C7 · index C18                  | repeatedFailure sentinel row, repeatDetector row, reminder row, routine alert row without a run (all leak, below) |
| audiences of the index row, AC 13 of S2 (2)                                                                                    | plan AC "do público"     | devices C18                                         | agents (`mcp`): fails                                                                                             |
| `session.*` title on the stream, AC 12 of S2                                                                                   | code `events.ts:95`      | created C17                                         | updated (rename) has no assertion; replay after delete fails                                                      |
| actions of AC 14, success (3)                                                                                                  | plan AC 14               | cancel C14 · retry C14                              | children (mutant F3 survived)                                                                                     |
| actions of AC 12, 13, refusal (3)                                                                                              | `routes/runs.ts`         | cancel C12 · retry C13 · children C13               | -                                                                                                                 |
| journal by mcp (3)                                                                                                             | `routes/memory.ts`       | hidden C15 · read-only C15 · writable C16           | -                                                                                                                 |
| subscriptions (3)                                                                                                              | code                     | owner C3 · device C1 · revoked C5                   | -                                                                                                                 |

Test policy: `checks.md` and the plan carry no `## Test policy` section; nothing to judge.

Swept `existing` (dependency failure): `pushChannel.ts:70-97` counts failures and removes dead subscriptions; holds.

## Faults injected

Scratch `git worktree`, removed afterwards; real tree porcelain empty before and after.

| Mutation                                               | Location                              | Killed                      |
| ------------------------------------------------------ | ------------------------------------- | --------------------------- |
| device subscription sent the unjudged payload          | `core/src/channels/pushChannel.ts:50` | yes (C1)                    |
| hidden notice keeps `runId`                            | `apps/api/src/access.ts:402`          | yes (C6, C10)               |
| `children` refuses every device, visible runs included | `apps/api/src/routes/runs.ts:108`     | no - C12, C13, C14 all pass |
| session title masking off                              | `apps/api/src/routes/events.ts:98`    | yes (C17)                   |
| mcp journal check removed                              | `apps/api/src/routes/memory.ts:635`   | yes (C15)                   |

## Hunted leaks

Reproduced with scratch tests at `540a2b8` and at `748c802`.

| #   | What reaches whom                                                                                                                                                                                                                                               | Where                                                                           | Origin                                                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------ |
| L1  | Full prompt of runs in a hidden folder, in title, body and push `tag`, to device push, inbox and stream and to `mordomo mcp`. End to end: two failures with sentinels running, default settings (threshold 2). The row has no `runId`, so it is judged visible. | `core/src/sentinels/repeatedFailure.ts:64-79`, `apps/api/src/access.ts:322-338` | pre-existing; contradicts AC 1, 6, 7                   |
| L2  | Prompt text of hidden runs ("You did this twice", body and `href`) to push, inbox, mcp. Detector called directly.                                                                                                                                               | `core/src/skills/repeatDetector.ts:171-181`                                     | pre-existing                                           |
| L3  | Task text of a hidden note in a reminder row (title, `messageParams.text`) to device push and inbox. Row injected in the shape `deliverReminders` writes, not end to end. The diff does rewrite the path in the push `tag`, which the base sent.                | `core/src/dashboards/reminders.ts:123-132`                                      | pre-existing                                           |
| L4  | Name of a routine in a hidden folder, and the alert summary, to device push and inbox (`routine.alert` with `runId: null`; event injected for a real hidden routine).                                                                                           | `core/src/notifications/recorder.ts` `routine.alert`                            | pre-existing                                           |
| L5  | `mordomo mcp` reads the index row with counts (`7 scanned · 7 added`, `messageParams`) with a folder hidden from agents.                                                                                                                                        | `apps/api/src/access.ts:367,412` (`hides: view.ownIndex()` is false for agents) | pre-existing behaviour; AC 13 of S2 unmet              |
| L6  | Replaying the stream (`?since=0`) after a hidden conversation is deleted sends its `session.created` title in full: no session record, so no `cwd`, so no masking (fails open).                                                                                 | `apps/api/src/routes/events.ts:97-98`                                           | pre-existing content; hole in the new fix, AC 12 of S2 |
| L7  | `session.updated` carries `lastRunId` of a hidden run to a device (the check reads only `runId`).                                                                                                                                                               | `apps/api/src/access.ts:342`                                                    | pre-existing                                           |

No leak found: `sessions.continue`, `POST /api/runs` with a hidden `sessionId` or `cwd` (all `404`, path written as
`(pasta oculta)`), error bodies of `cancel`, `retry`, `children` (generic message, no path or name).

## Edited older tests

C154, C176, C177, C48: no assertion about hidden content was weakened (C154 keeps `not.toContain(fin)` and pins title,
`runId`, `href`; its hidden rows have no body). C159 narrowed: every `index` row is now dropped from the differential
comparison (`tests/memoria.access-paths.test.ts:681-683`), so a difference in their other fields would not be seen.

## Notes

- `docs/security.md` says nothing of a hidden folder reaches the inbox with content; L1 to L4 contradict it.
- `AGENTS.md` asks for profile `ui` on features that change a screen; this one adds screen copy (AC 11) and declares `standard`.

## Gate

`npm test` - 4106 passed, 1 failed, 3 skipped. The failure is `tests/paineis.refresh.test.ts` C13, which also fails at `748c802`.
