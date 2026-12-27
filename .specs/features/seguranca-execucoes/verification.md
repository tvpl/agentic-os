# Segurança das execuções e avisos verification

**Verdict**: FAIL
**Profile**: ui
**Diff range**: 748c802..9e245cc7
**Round**: 2 - scoped
**Verifier**: independent sub-agent (author != verifier)

All 25 checks pass and prove their claims. The verdict is FAIL because hidden prompt text still reaches a paired device
and `mordomo mcp` through stored rows that no check covers (AC 20), and two mutants survived. Everything below was
verified at `9e245cc7`; the fix round is `2b582a70..9e245cc7`.

## Binding sources

The plan marks no source binding and draws no screen, so there is nothing to compare and no arrangement to enumerate.
The one screen change is the notice's copy (AC 11), covered by C11.

## Round 1 gaps

| Gap                                                     | State at 9e245cc7                                                                             |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| L1 repeated-failure row quotes a hidden prompt          | closed for rows written now (C19); open for rows already stored (G1) and for triage rows (G2) |
| L2 did-it-twice row                                     | closed for rows written now (C20); open for rows already stored (G1)                          |
| L3 reminder of a hidden note                            | closed, stored rows included: judged by `href` at read time (C21)                             |
| L4 routine alert names a hidden routine                 | closed for rows written now (C22); stored rows carry no `routineId` (G1)                      |
| L5 `mcp` reads index counts                             | closed (C23)                                                                                  |
| L6 replay after delete says the title                   | closed (C24)                                                                                  |
| L7 `lastRunId` of a hidden run                          | closed (C24)                                                                                  |
| Surviving mutant: `children` refuses every device       | closed: killed by C14                                                                         |
| `session.updated` rename has no assertion               | still none (G5); the behaviour holds in a scratch probe                                       |
| `checks.md` cited ACs the plan lacked, numbers repeated | closed: plan has AC 1 to 21                                                                   |
| Profile `standard` against `AGENTS.md`                  | closed: `ui`                                                                                  |

## Checks

Proofs: `npx vitest run tests/seguranca.execucoes.test.ts tests/memoria.access-round2.test.ts -t "C([1-9]|1[02-79]|2[0-5]) |C176 "`
(24 tests, each listed as passed) and `npm run test -w apps/command-centre -- src/hooks/notificationHidden.test.ts -t "C11 "`
(1 passed). `T` = `tests/seguranca.execucoes.test.ts`.

| Check | Claim                                                   | Proof run   | Evidence                                                                                                                | Result |
| ----- | ------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------- | ------ |
| C1    | device push of a hidden failure has no content          | C1 passed   | T:79 `toEqual([...notice])`, T:83-84 `not.toContain("ZZSEGREDO" / runId)`                                               | PASS   |
| C2    | cited hidden path written over in push                  | C2 passed   | T:92 `toBe("see (pasta oculta) now")`                                                                                   | PASS   |
| C3    | owner push is the whole row                             | C3 passed   | T:97 `toEqual([...])` on the owner endpoint                                                                             | PASS   |
| C4    | no judge or a throwing one: only the owner              | C4 passed   | T:116 `toEqual(["https://push.example/owner"])`                                                                         | PASS   |
| C5    | revoked device is sent nothing                          | C5 passed   | T:124-125 `toEqual([])`, `toHaveLength(1)`                                                                              | PASS   |
| C6    | device list carries the notice, unread 1                | C6 passed   | T:150 `toEqual({ items: [notice(whole)], unread: 1 })`                                                                  | PASS   |
| C7    | mcp gets the notice, no prompt                          | C7 passed   | T:157-158 titles `[HIDDEN]`, `not.toContain("ZZSEGREDO")`                                                               | PASS   |
| C8    | mcp reads the path written over                         | C8 passed   | T:164 `toBe("see (pasta oculta) now")`                                                                                  | PASS   |
| C9    | owner reads the row whole                               | C9 passed   | T:170 `toMatchObject({ runId, body: SECRET, title: "Run failed" })`                                                     | PASS   |
| C10   | device stream carries the notice                        | C10 passed  | T:186-188 `toMatchObject({..., runId: null, href: null})`, no text, no run id                                           | PASS   |
| C11   | pt-BR and en text                                       | C11 passed  | `apps/command-centre/src/hooks/notificationHidden.test.ts:11-15` `toEqual({title: "Aviso oculto", ...})`                | PASS   |
| C12   | cancel is 403 folder_hidden, status unchanged           | C12 passed  | T:380-381 `toEqual([403, "folder_hidden"])`, `toBe(run.status)`                                                         | PASS   |
| C13   | retry and children 403, no run created                  | C13 passed  | T:387-389 both `[403, "folder_hidden"]`, `toBe(before)`                                                                 | PASS   |
| C14   | owner and device-on-visible accepted, children included | C14 passed  | T:394-396, 403 `.toBe(200)`, 405 `toBeLessThan(300)`                                                                    | PASS   |
| C15   | mcp journal refused, file unchanged                     | C15 passed  | T:422-426 `[403,"folder_hidden"]`, `[403,"folder_read_only"]`, `toBe(before)`                                           | PASS   |
| C16   | mcp writes a writable journal                           | C16 passed  | T:431-432 `toBe(200)`, `toContain("linha do mcp")`                                                                      | PASS   |
| C17   | session.created title written over                      | C17 passed  | T:204-205 `toBe("(pasta oculta)")`, `not.toContain("ZZSEGREDO")`                                                        | PASS   |
| C18   | device reads the index row without body and params      | C176 passed | `tests/memoria.access-round2.test.ts:455-456` `length > 0`, `toMatchObject({ body: null, messageParams: null })` (C176) | PASS   |
| C19   | repeated failure row carries no prompt                  | C19 passed  | T:222-224 owner `toContain("failed 2 times")`, others `not.toContain("ZZSEGREDO")`                                      | PASS   |
| C20   | did-it-twice row carries no prompt                      | C20 passed  | T:240-241 `toContain("skill.repeat")`, `not.toContain("ZZSEGREDO")`                                                     | PASS   |
| C21   | reminder of a hidden note carries no text               | C21 passed  | T:258 `not.toContain("ZZSEGREDO")`                                                                                      | PASS   |
| C22   | routine alert carries no name, id, summary              | C22 passed  | T:281-283 `not.toContain("ZZSEGREDO")`, `not.toContain("zzrotina")`                                                     | PASS   |
| C23   | mcp reads the index row without counts                  | C23 passed  | T:319 `toMatchObject({ title: "Index finished", body: null })` (`messageParams` not asserted here)                      | PASS   |
| C24   | gone conversation says no title, no hidden lastRunId    | C24 passed  | T:335-337 `toContain("session.created")`, `not.toContain("ZZSEGREDO" / runId)`                                          | PASS   |
| C25   | no triage of a hidden finding, triage of a visible one  | C25 passed  | T:311-313 `toMatchObject({ skipped: "disabled", runId: null })`, `not.toBe("disabled")`                                 | PASS   |

## Coverage

| Set (size)                                       | Recomputed from                                       | Member -> proof                                                                                | Unproven                                                                                                             |
| ------------------------------------------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| channels to a non-owner (4)                      | plan Flow, code                                       | push C1 · device list C6 · mcp list C7 · stream C10                                            | -                                                                                                                    |
| subscriptions (3)                                | code                                                  | owner C3 · device C1 · revoked C5                                                              | -                                                                                                                    |
| audiences of `GET /api/notifications` (3)        | route                                                 | owner C9 · device C6 · mcp C7                                                                  | -                                                                                                                    |
| rows that quote hidden text, written now (AC 20) | `rg "notifications.add"`, `recorder.ts`               | run failure C1 · repeated failure C19 · repeated prompt C20 · reminder C21 · routine alert C22 | triage row made before the folder was hidden (G2); silent-routine row (code read: `routineId` carried, no assertion) |
| the same rows already stored before this change  | the inbox table (500 rows kept)                       | reminder by `href`                                                                             | repeated failure, repeated prompt, routine rows (G1)                                                                 |
| index row audiences (2)                          | AC 19                                                 | devices C18 · agents C23                                                                       | -                                                                                                                    |
| `session.*` to a device (AC 18)                  | `core/src/runs/sessionStore.ts:90-226`                | created C17 · gone C24 · hidden `lastRunId` C24                                                | rename title (G5) · visible `lastRunId` kept (G4)                                                                    |
| fail-closed lookups added by the fix (3)         | `apps/api/src/access.ts:250-296`, `events.ts:104-106` | gone conversation C24                                                                          | gone note (G3) · gone routine (no assertion)                                                                         |
| actions of AC 12, 13 refusal (3)                 | `routes/runs.ts`                                      | cancel C12 · retry C13 · children C13                                                          | -                                                                                                                    |
| actions of AC 14 success (3)                     | plan AC 14                                            | cancel C14 · retry C14 · children C14                                                          | -                                                                                                                    |
| journal by mcp (3)                               | `routes/memory.ts`                                    | hidden C15 · read-only C15 · writable C16                                                      | -                                                                                                                    |

Test policy: neither `checks.md` nor the plan carries a `## Test policy` section; nothing to judge.

Swept `existing` (dependency failure): carried from `540a2b8`; the fix did not touch `core/src/channels/pushChannel.ts`.

## Faults injected

Scratch `git worktree`, removed afterwards; real tree porcelain empty before and after.

| Mutation                                               | Location                                | Killed                  |
| ------------------------------------------------------ | --------------------------------------- | ----------------------- |
| `children` refuses every device, visible runs included | `apps/api/src/routes/runs.ts:106`       | yes (C14)               |
| `lastRunId` always sent as null to a device            | `apps/api/src/routes/events.ts:111`     | no - C10, C17, C24 pass |
| a reminder whose note is gone is judged visible        | `apps/api/src/access.ts:254`            | no - C21 passes         |
| repeat row written without `runId`                     | `core/src/skills/repeatDetector.ts:181` | yes (C20)               |
| agents' index row keeps its counts                     | `apps/api/src/access.ts:429`            | yes (C23)               |

## Ranked gaps

| #   | Gap                                                                                                                                                                                                                                                                                                                     | Where                                        | Reachable in real use                                        | Origin                                                   |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------- |
| G1  | Rows stored before this change still give a hidden prompt (repeated failure, did-it-twice) to a device's list and to `mordomo mcp`: they have no `runId`. Reproduced by inserting rows in the old shape. Routine rows without `routineId` likewise (code read). AC 20 unmet for them; the plan says nothing to migrate. | `apps/api/src/access.ts:284-296`, `:337-355` | yes, on any upgraded install with such rows                  | pre-existing, not closed                                 |
| G2  | A triage row copies the finding's title (the hidden prompt) but carries the triage run's `runId`. Triaged before the folder is hidden, it reaches device and `mcp` whole afterwards. Reproduced with a stubbed triage runner. The triage run's own prompt holds the same title (not probed).                            | `core/src/sentinels/triage.ts:141-157`       | yes: triage is on by default and folders can be hidden later | pre-existing; the fix only skips findings already hidden |
| G3  | No proof that a reminder of a deleted or moved note stays hidden                                                                                                                                                                                                                                                        | `apps/api/src/access.ts:254`                 | only if the code regresses                                   | introduced (untested line)                               |
| G4  | No proof a device still receives a visible `lastRunId`                                                                                                                                                                                                                                                                  | `apps/api/src/routes/events.ts:111`          | only if the code regresses                                   | introduced (untested line)                               |
| G5  | No proof for the rename title of a hidden conversation                                                                                                                                                                                                                                                                  | `apps/api/src/routes/events.ts:100-108`      | only if the code regresses                                   | carried from round 1                                     |

Lesser, from reading only, not reproduced: the triage check is fail-open when the quoted run row is gone
(`core/src/sentinels/triage.ts:196-198`).

## Other probes

- Push: a hidden row's `tag`, title, body and `href` are the notice's (C1); no further leak found beyond rows G1 and G2
  produce (those are judged visible, so a later push would carry them).
- Sentinels list: no hidden text for a device; `lastTitle` and `lastFiredAt` of a hidden finding are null, so it is left
  out without a notice (`apps/api/src/routes/sentinels.ts:28`; `docs/security.md` states this).
- Stream: renaming a hidden conversation sends no title.

## Notes

- `docs/security.md` says a notification about a hidden run reaches a device as a notice with no content; G1 and G2
  contradict it.

## Gate

`npm test` - 4113 passed, 1 failed, 3 skipped. The failure is `tests/paineis.refresh.test.ts` C13, which also fails at
`748c802` (round 1 and the owner's note; not re-run on the base in this round). `eslint` on the changed files: clean.
