# Segurança das execuções e avisos verification

**Verdict**: FAIL
**Profile**: ui
**Diff range**: 748c802..f3442610
**Round**: 3 - scoped
**Verifier**: independent sub-agent (author != verifier)

All 29 checks pass, G1 to G5 of round 2 are closed and the five faults of this round were killed. The verdict is FAIL
only for two routine cases that round 2 already listed as unproven and no check asserts yet (R1). Both are test gaps: no
leak through them was found. One residual leak outside the acceptance criteria is reported (R2). This was the last
round, so the decision is the owner's. The fix is `d5c832c7..f3442610`; proofs, gate, lint, coverage of the touched rows
and faults were verified at `f3442610`.

## Binding sources

Carried from `9e245cc7`: the plan marks no source binding and draws no screen. The fix touched no screen.

## Round 2 gaps

| Gap                                                   | State at f3442610                                                                          |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| G1 rows stored before the feature give hidden prompts | closed: hidden while a folder is (`apps/api/src/access.ts:345-355`, `:366`; C26)           |
| G2 triage row made before the folder was hidden       | closed: sentinel-origin runs and their rows are hidden (`apps/api/src/access.ts:323`; C27) |
| G3 reminder of a gone note, no proof                  | closed (C28, mutant killed)                                                                |
| G4 visible `lastRunId`, no proof                      | closed (C29, mutant killed)                                                                |
| G5 rename title, no proof                             | closed (C29, mutant killed)                                                                |

## Checks

Proofs re-run in full: `npx vitest run tests/seguranca.execucoes.test.ts tests/memoria.access-round2.test.ts -t "C([1-9]|1[02-79]|2[0-9]) |C176 "`
(28 tests, each listed as passed) and `npm run test -w apps/command-centre -- src/hooks/notificationHidden.test.ts -t "C11 "`
(1 passed). `T` = `tests/seguranca.execucoes.test.ts`. Verdicts of C1 to C25 carried from `9e245cc7` (the fix only added
tests), citations refreshed; C26 to C29 verified at `f3442610`.

| Check | Claim                                                           | Proof run   | Evidence                                                                                                                | Result |
| ----- | --------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------- | ------ |
| C1    | device push of a hidden failure has no content                  | C1 passed   | T:79 `toEqual([...notice])`, T:83-84 `not.toContain("ZZSEGREDO" / runId)`                                               | PASS   |
| C2    | cited hidden path written over in push                          | C2 passed   | T:92 `toBe("see (pasta oculta) now")`                                                                                   | PASS   |
| C3    | owner push is the whole row                                     | C3 passed   | T:97 `toEqual([...])` on the owner endpoint                                                                             | PASS   |
| C4    | no judge or a throwing one: only the owner                      | C4 passed   | T:116 `toEqual(["https://push.example/owner"])`                                                                         | PASS   |
| C5    | revoked device is sent nothing                                  | C5 passed   | T:124-125 `toEqual([])`, `toHaveLength(1)`                                                                              | PASS   |
| C6    | device list carries the notice, unread 1                        | C6 passed   | T:150 `toEqual({ items: [notice(whole)], unread: 1 })`                                                                  | PASS   |
| C7    | mcp gets the notice, no prompt                                  | C7 passed   | T:157-158 titles `[HIDDEN]`, `not.toContain("ZZSEGREDO")`                                                               | PASS   |
| C8    | mcp reads the path written over                                 | C8 passed   | T:164 `toBe("see (pasta oculta) now")`                                                                                  | PASS   |
| C9    | owner reads the row whole                                       | C9 passed   | T:170 `toMatchObject({ runId, body: SECRET, title: "Run failed" })`                                                     | PASS   |
| C10   | device stream carries the notice                                | C10 passed  | T:186-188 `toMatchObject({..., runId: null, href: null})`, no text, no run id                                           | PASS   |
| C11   | pt-BR and en text                                               | C11 passed  | `apps/command-centre/src/hooks/notificationHidden.test.ts:11-15` `toEqual({title: "Aviso oculto", ...})`                | PASS   |
| C12   | cancel is 403 folder_hidden, status unchanged                   | C12 passed  | T:441-442 `toEqual([403, "folder_hidden"])`, `toBe(run.status)`                                                         | PASS   |
| C13   | retry and children 403, no run created                          | C13 passed  | T:448-450 both `[403, "folder_hidden"]`, `toBe(before)`                                                                 | PASS   |
| C14   | owner and device-on-visible accepted, children included         | C14 passed  | T:455-457, 464 `.toBe(200)`, 466 `toBeLessThan(300)`                                                                    | PASS   |
| C15   | mcp journal refused, file unchanged                             | C15 passed  | T:483-487 `[403,"folder_hidden"]`, `[403,"folder_read_only"]`, `toBe(before)`                                           | PASS   |
| C16   | mcp writes a writable journal                                   | C16 passed  | T:492-493 `toBe(200)`, `toContain("linha do mcp")`                                                                      | PASS   |
| C17   | session.created title written over                              | C17 passed  | T:204-205 `toBe("(pasta oculta)")`, `not.toContain("ZZSEGREDO")`                                                        | PASS   |
| C18   | device reads the index row without body and params              | C176 passed | `tests/memoria.access-round2.test.ts:455-456` `length > 0`, `toMatchObject({ body: null, messageParams: null })` (C176) | PASS   |
| C19   | repeated failure row carries no prompt                          | C19 passed  | T:222-224 owner `toContain("failed 2 times")`, others `not.toContain("ZZSEGREDO")`                                      | PASS   |
| C20   | did-it-twice row carries no prompt                              | C20 passed  | T:240-241 `toContain("skill.repeat")`, `not.toContain("ZZSEGREDO")`                                                     | PASS   |
| C21   | reminder of a hidden note carries no text                       | C21 passed  | T:258 `not.toContain("ZZSEGREDO")`                                                                                      | PASS   |
| C22   | routine alert carries no name, id, summary                      | C22 passed  | T:281-283 `not.toContain("ZZSEGREDO")`, `not.toContain("zzrotina")`                                                     | PASS   |
| C23   | mcp reads the index row without counts                          | C23 passed  | T:380 `toMatchObject({ title: "Index finished", body: null })` (`messageParams` not asserted here)                      | PASS   |
| C24   | gone conversation says no title, no hidden lastRunId            | C24 passed  | T:396-398 `toContain("session.created")`, `not.toContain("ZZSEGREDO" / runId)`                                          | PASS   |
| C25   | no triage of a hidden finding, triage of a visible one          | C25 passed  | T:311-313 `toMatchObject({ skipped: "disabled", runId: null })`, `not.toBe("disabled")`                                 | PASS   |
| C26   | old-shape rows hidden while a folder is, whole with none        | C26 passed  | T:326-327 titles `HIDDEN` x4, `not.toContain("ZZSEGREDO")`; T:329 whole again                                           | PASS   |
| C27   | triage run and its row hidden from device and mcp               | C27 passed  | T:348-350 `toEqual([HIDDEN])`, `not.toContain("ZZSEGREDO")`, run `.toBe(404)`                                           | PASS   |
| C28   | reminder of a note gone from the index is hidden                | C28 passed  | T:356 `toEqual([HIDDEN])`                                                                                               | PASS   |
| C29   | visible `lastRunId` kept, no new title of a hidden conversation | C29 passed  | T:372-374 `toContain("(pasta oculta)")`, `not.toContain("ZZSEGREDO novo")`, `toContain('"lastRunId":"<id>"')`           | PASS   |

## Coverage

Rows the fix touched are recomputed at `f3442610`; the others are carried from `9e245cc7`.

| Set (size)                                         | Recomputed from                          | Member -> proof                                                                                     | Unproven                            |
| -------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------- |
| channels to a non-owner (4), carried               | plan Flow, code                          | push C1 · device list C6 · mcp list C7 · stream C10                                                 | -                                   |
| subscriptions (3), carried                         | code                                     | owner C3 · device C1 · revoked C5                                                                   | -                                   |
| audiences of `GET /api/notifications` (3), carried | route                                    | owner C9 · device C6 · mcp C7                                                                       | -                                   |
| rows that quote hidden text (AC 20)                | `rg "notifications.add"`, `recorder.ts`  | run failure C1 · repeated failure C19 · repeated prompt C20 · reminder C21, C28 · routine alert C22 | silent-routine row written now (R1) |
| rows without an origin (AC 22) (4)                 | `access.ts:345-355`                      | repeated failure, repeated prompt, silent routine, routine alert: C26                               | -                                   |
| triage (AC 21, 23) (2)                             | `triage.ts`, `access.ts:323`             | run C27 · row C27 · not started for a hidden finding C25                                            | -                                   |
| index row audiences (2), carried                   | AC 19                                    | devices C18 · agents C23                                                                            | -                                   |
| `session.*` to a device (AC 18)                    | `sessionStore.ts:90-226`                 | created C17 · gone C24 · hidden `lastRunId` C24 · visible `lastRunId` C29 · rename title C29        | -                                   |
| fail-closed lookups (3)                            | `access.ts:250-296`, `events.ts:104-106` | gone conversation C24 · gone note C28                                                               | gone routine (R1)                   |
| actions of AC 12, 13 refusal (3), carried          | `routes/runs.ts`                         | cancel C12 · retry C13 · children C13                                                               | -                                   |
| actions of AC 14 success (3), carried              | plan AC 14                               | cancel C14 · retry C14 · children C14                                                               | -                                   |
| journal by mcp (3), carried                        | `routes/memory.ts`                       | hidden C15 · read-only C15 · writable C16                                                           | -                                   |

Test policy: neither `checks.md` nor the plan carries a `## Test policy` section; nothing to judge.

Swept `existing` (dependency failure): carried from `540a2b8`; no later diff touched `core/src/channels/pushChannel.ts`.

## Faults injected

Verified at `f3442610`. Scratch `git worktree`, removed afterwards; real tree porcelain empty before and after.

| Mutation                                        | Location                            | Killed    |
| ----------------------------------------------- | ----------------------------------- | --------- |
| a reminder whose note is gone is judged visible | `apps/api/src/access.ts:254`        | yes (C28) |
| `lastRunId` always sent as null to a device     | `apps/api/src/routes/events.ts:111` | yes (C29) |
| only `session.created` has its title masked     | `apps/api/src/routes/events.ts:108` | yes (C29) |
| a sentinel-origin run is not hidden             | `apps/api/src/access.ts:323`        | yes (C27) |
| old routine rows judged visible                 | `apps/api/src/access.ts:354`        | yes (C26) |

## Ranked gaps

| #   | Gap                                                                                                                                                                                                                                                                                                                                                   | Where                                                                   | Reachable in real use                                                                                                           |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| R1  | No check drives the silent-routine sentinel for a hidden routine (AC 20 "rotina calada"), nor a row of a deleted routine. C22 covers the alert's judgment and C26 the old shape. A scratch probe shows the silent-routine row of a hidden routine reaches neither device, push nor `mcp`; the deleted routine was judged by reading only.             | `core/src/sentinels/silentRoutine.ts:109`, `apps/api/src/access.ts:294` | no leak today; only if the code regresses                                                                                       |
| R2  | If the owner retries a triage run, the copy is an ordinary `manual` run with the same prompt, which holds the finding's title. A device reads it (`GET /api/runs/:id` 200 with the hidden text, reproduced). If that copy fails, its inbox row would quote the prompt's start (not probed). No AC or check covers it, so it does not set the verdict. | `core/src/execution/service.ts:255-268`                                 | yes, but only after a finding about a folder was triaged before it was hidden and the owner then retries that run; pre-existing |

## Gate

`npm test` - 4117 passed, 1 failed, 3 skipped. The failure is `tests/paineis.refresh.test.ts` C13, which also fails at
`748c802` (round 1 and the owner's note; not re-run on the base since). `eslint` on the changed files: clean.
