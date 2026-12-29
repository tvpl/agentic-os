/** The second brain: the file index, search, graph, previews, recall, the journal, hygiene and bi-temporal facts. */
import { z } from "zod";
import { isAbsolutePath } from "../workContext.js";
import { FOLDER_LEVELS } from "../settings.js";
import { IdParams, QueryFlag, err, notFound } from "./common.js";
import { ContextQuery, contextNotFound } from "./contexts.js";
import { route } from "./route.js";
import { RunStatusSchema } from "./wire.js";

// ---- schemas ---------------------------------------------------------------------------------------------------

export const JOURNAL_SECTION_NAMES = ["Today", "Decisions", "Open loops", "Runs"] as const;

/** The closed lists of .specs/features/cerebro-natureza, door 1: what a note is, and whose. */
const NATUREZA_VALUES = ["fato", "opiniao", "plano", "hipotese", "relato"] as const;
const ESCOPO_VALUES = ["pessoal", "equipe", "externo"] as const;
/** A query that takes a comma-separated list of one closed list: every item one of its values, none empty. */
const closedList = (values: readonly string[]) => {
  const item = `(?:${values.join("|")})`;
  return z
    .string()
    .regex(new RegExp(`^${item}(?:,${item})*$`), `expected a comma-separated list of ${values.join(", ")}`)
    .optional();
};
const NaturezaQuery = closedList(NATUREZA_VALUES);
const EscopoQuery = closedList(ESCOPO_VALUES);
/** A file's nature and scope as the search and the recall answer them: read through the closed lists, or null. */
const NaturezaSchema = z.enum(NATUREZA_VALUES).nullable();
const EscopoSchema = z.enum(ESCOPO_VALUES).nullable();

const IndexStatsSchema = z.object({
  scanned: z.number(),
  added: z.number(),
  updated: z.number(),
  removed: z.number(),
  skippedExcluded: z.number(),
  skippedBinary: z.number(),
  related: z.number(),
  durationMs: z.number(),
  /** Vectors (re)computed by the pass; present only while the semantic search is on. */
  embedded: z.number().optional(),
});

const FileRowSchema = z.object({
  id: z.number(),
  root: z.string(),
  path: z.string(),
  rel: z.string(),
  name: z.string(),
  ext: z.string(),
  dir: z.string(),
  area: z.string().nullable(),
  size: z.number(),
  mtime: z.number(),
  indexedAt: z.number(),
  title: z.string().nullable(),
  tags: z.array(z.string()),
  /** Dataview-style `key:: value` inline fields (markdown only): the keys are the user's. */
  fields: z.record(z.string(), z.string()),
});

const SearchHitSchema = FileRowSchema.extend({
  snippet: z.string().nullable(),
  /** `via` `text`: the BM25 of FTS5 (lower is better); otherwise the reciprocal-rank-fusion score (higher is better). */
  score: z.number(),
  /** Which half of the search found the file: the words, the vectors, or both. */
  via: z.enum(["text", "semantic", "both"]),
  /** The file's nature and scope (cerebro-natureza, AC 10): null when it has none, or a value outside the lists. */
  natureza: NaturezaSchema,
  escopo: EscopoSchema,
  /** A hit the vectors ranked: the heading path of the file's best section (joined by " > "); absent on a text hit. */
  section: z.string().optional(),
  /** That section's first body line (1-based); absent on a text hit. */
  line: z.number().int().optional(),
});

const SemanticStatusSchema = z.object({
  enabled: z.boolean(),
  provider: z.string().nullable(),
  /** Where the cosine is computed; null while the search is off (nothing is loaded then). */
  backend: z.enum(["sqlite-vec", "js"]).nullable(),
  /** The files with at least one section vector the caller may see. */
  vectors: z.number(),
  /** The section vectors the caller may see (one per section, cerebro-busca-significado door 1). */
  sections: z.number(),
  /** The id of the local model in use; null for `hash` and `http`. */
  model: z.string().nullable(),
  /** Why an enabled search has no endpoint it may use, or door 7's `model_missing` / `platform_unsupported`. */
  blocked: z.string().nullable(),
  error: z.string().nullable(),
  /** Only while the provider is `local` (G15): its model's state and whether this computer has the runtime. */
  local: z
    .object({
      state: z.enum(["absent", "downloading", "ready", "failed"]),
      platform: z.object({ ok: z.boolean(), reason: z.literal("platform_unsupported").optional() }),
    })
    .optional(),
});

/** A model's state in `<home>/models/` (cerebro-busca-significado, door 8). */
const ModelStateSchema = z.enum(["absent", "downloading", "ready", "failed"]);

/** The version of a note: `sha256:` plus the hex digest of its exact bytes. */
export const NoteVersionSchema = z
  .string()
  .regex(/^sha256:[0-9a-f]{64}$/, "expected sha256: and 64 hex digits");

const NoteWrittenSchema = z.object({
  /** The file as the index names it. */
  path: z.string(),
  name: z.string(),
  version: NoteVersionSchema,
  size: z.number(),
  mtime: z.number(),
});

/**
 * The kinds of a property (.specs/features/cerebro-vista-notas, door 3), fixed by its key: `tags`, `aliases` are `list`;
 * `created`, `updated`, `last_reviewed`, `due` are `date`; `status` is `status`; `natureza`, `escopo` are `select`;
 * `review_every` is `interval`; any other key is `text`.
 */
export const PROPERTY_KINDS = ["text", "list", "date", "status", "select", "interval"] as const;

/** One `key: value` line at the top level of a note's front matter (door 2). */
const PropertySchema = z.object({
  key: z.string(),
  kind: z.enum(PROPERTY_KINDS),
  value: z.union([z.string(), z.array(z.string())]),
});

const NoteReadSchema = NoteWrittenSchema.extend({
  content: z.string(),
  /** False for a file that is not an editable note under `memory/`; `reason` says why. */
  editable: z.boolean(),
  reason: z.string().optional(),
  /** The properties of the front matter, in file order. */
  properties: z.array(PropertySchema),
  /** The lines of the front matter the property reader does not understand, as they are; null when there are none. */
  otherProperties: z.string().nullable(),
  /** Where the body starts: the offset (in characters of `content`) of the first character after the closing `---`. */
  bodyStart: z.number().int().min(0),
});

/** Why an entry of the tree cannot be edited (.specs/features/cerebro-vista-notas, AC 8 and amendment 9). */
export const TREE_REASONS = ["outside_memory", "generated", "not_markdown"] as const;

/** One level of the notes tree (door 1): built from the `files` rows only. */
const MemoryTreeSchema = z.object({
  /** `memory/` then the enabled indexed folders; with a context, its `ok` paths then its notes folder. */
  roots: z.array(
    z.object({
      path: z.string(),
      name: z.string(),
      editable: z.boolean(),
      /** True while an index pass runs (a pass walks every root). */
      indexing: z.boolean(),
    }),
  ),
  /** The root asked for (or the first one); null only when there is no root at all. */
  root: z.string().nullable(),
  /** The folder listed, relative to the root, with `/` (`""` for the root itself). */
  dir: z.string(),
  folders: z.array(
    z.object({
      rel: z.string(),
      name: z.string(),
      /** Indexed files under the folder, at any depth, that today's policy shows. */
      count: z.number().int().min(0),
      editable: z.boolean(),
      reason: z.enum(TREE_REASONS).optional(),
      /**
       * The folder's access when it is not `write` for both audiences (.specs/features/cerebro-memoria-confiavel, door
       * 12): its own entry's levels or the ones it inherits from the nearest entry above it.
       */
      access: z.object({ agents: z.enum(FOLDER_LEVELS), devices: z.enum(FOLDER_LEVELS) }).optional(),
    }),
  ),
  files: z.array(
    z.object({
      id: z.number(),
      rel: z.string(),
      name: z.string(),
      title: z.string().nullable(),
      /** The front matter's `type`, as the index holds it in `fields`. */
      type: z.string().nullable(),
      mtime: z.number(),
      editable: z.boolean(),
      reason: z.enum(TREE_REASONS).optional(),
    }),
  ),
  /** The id of the folder's index note: its `_index.md`, else the first of index.md, README.md, CLAUDE.md, AGENTS.md. */
  indexNote: z.number().nullable(),
  /** More than 1 000 entries: the first 1 000 in the order asked for are listed. */
  truncated: z.boolean(),
  /** How many entries were left out (0 when nothing was). */
  omitted: z.number().int().min(0),
});

const LinkKindSchema = z.enum(["markdown-link", "wikilink"]);

const BacklinkSchema = z.object({
  /** The file that holds the link. */
  file: FileRowSchema,
  kind: LinkKindSchema,
  line: z.number(),
  label: z.string().nullable(),
});

const OutgoingLinkSchema = z.object({
  kind: LinkKindSchema,
  /** Markdown link: the absolute path it names. Wikilink: the name it uses (`folder/name`, lower case, no `.md`). */
  target: z.string(),
  label: z.string().nullable(),
  line: z.number(),
  /** The file the link leads to today; `null` when it leads nowhere (a broken link). */
  resolved: FileRowSchema.nullable(),
  /** Other files a wikilink could have meant; `resolved` is the one the resolution order took. */
  alternatives: z.array(FileRowSchema),
});

const IndexingStatusSchema = z.object({
  state: z.enum(["idle", "running"]),
  /** Where a pass runs: a worker thread, or (no worker script) the service's own thread. */
  mode: z.enum(["worker", "inline"]),
  runId: z.string().nullable(),
  phase: z.enum(["scan", "index", "prune", "related", "vectors"]).nullable(),
  scanned: z.number(),
  total: z.number().nullable(),
  /** A pass of the previous process died; the start of this one takes it up again. */
  interrupted: z.boolean(),
});

const AreaCountSchema = z.object({ area: z.string(), count: z.number() });
const ExtCountSchema = z.object({ ext: z.string(), count: z.number() });
const TagCountSchema = z.object({ tag: z.string(), count: z.number() });

const GraphNodeSchema = z.object({
  id: z.number(),
  name: z.string(),
  rel: z.string(),
  path: z.string(),
  ext: z.string(),
  area: z.string().nullable(),
  dir: z.string(),
  size: z.number(),
  mtime: z.number(),
  title: z.string().nullable(),
  tags: z.array(z.string()),
  fields: z.record(z.string(), z.string()).optional(),
});

const GraphDataSchema = z.object({
  nodes: z.array(GraphNodeSchema),
  edges: z.array(
    z.object({
      source: z.number(),
      target: z.number(),
      kind: z.enum(["markdown-link", "wikilink", "same-dir", "related"]),
      why: z.string(),
    }),
  ),
  truncated: z.boolean(),
  totalFiles: z.number(),
});

const PreviewResultSchema = z.object({
  kind: z.enum(["text", "binary", "blocked", "too-large"]),
  content: z.string().nullable(),
  truncated: z.boolean(),
  size: z.number(),
  message: z.string().nullable(),
  /** Whether the file is a note the owner can edit (a `.md` under memory/ that is not generated). */
  editable: z.boolean(),
});

const RecallResultSchema = z.object({
  question: z.string(),
  keywords: z.array(z.string()),
  answerContext: z.array(
    z.object({
      path: z.string(),
      section: z.string(),
      excerpt: z.string(),
      score: z.number(),
      why: z.string(),
      via: z.string().optional(),
      /** What the excerpt is (cerebro-natureza, AC 11): its passage's, its file's, its generated section's, or null. */
      natureza: NaturezaSchema,
      /** The file's scope, or null. */
      escopo: EscopoSchema,
      /**
       * The file's place (1-based) in the personalized PageRank (.specs/features/cerebro-entidades-resumos, door 5);
       * only while `memory.recall.graph.enabled` is on.
       */
      graph: z.number().int().min(1).optional(),
    }),
  ),
  tokensEstimate: z.number(),
  candidatesConsidered: z.number(),
  opened: z.number(),
  candidates: z.array(z.object({ path: z.string(), score: z.number(), why: z.string() })),
  durationMs: z.number(),
  /**
   * The recall found no section that answers (.specs/features/cerebro-busca-significado, door 4): `no_match` with no
   * keyword or no candidate, `weak` when no section matches half of the keywords and none is near enough in meaning;
   * `answerContext` is then empty.
   */
  abstained: z.boolean(),
  abstainReason: z.enum(["no_match", "weak"]).nullable(),
  /** What the local reranker did (door 5): `off`, `used`, `skipped` (none ready), `timeout` or `failed`. */
  rerank: z.enum(["off", "used", "skipped", "timeout", "failed"]),
});

const RecallStatsSchema = z.object({
  totalRecalls: z.number(),
  totalTokens: z.number(),
  paths: z.array(z.object({ path: z.string(), count: z.number(), lastAt: z.number() })),
  lastAt: z.number().nullable(),
});

const JournalSectionsSchema = z.array(z.object({ name: z.string(), lines: z.array(z.string()) }));

const JournalDaySchema = z.object({
  date: z.string(),
  path: z.string(),
  content: z.string(),
  /** True when the file was created by this call. */
  created: z.boolean(),
});

const HygieneKind = z.enum([
  "orphan",
  "dangling-link",
  "stale",
  "skill-never-run",
  "silent-routine",
  "unused-connector",
]);

const HygieneReportSchema = z.object({
  generatedAt: z.number(),
  counts: z.object({
    orphan: z.number(),
    "dangling-link": z.number(),
    stale: z.number(),
    "skill-never-run": z.number(),
    "silent-routine": z.number(),
    "unused-connector": z.number(),
  }),
  items: z.array(
    z.object({
      kind: HygieneKind,
      id: z.string(),
      name: z.string(),
      detail: z.string(),
      action: z.enum(["open", "disconnect", "archive", "link"]),
    }),
  ),
  /** cerebro-perguntar, door 4: the links of notes that lead nowhere the caller may read, the first `perKind`. */
  brokenLinks: z.object({
    count: z.number(),
    items: z.array(z.object({ path: z.string(), name: z.string(), target: z.string(), line: z.number() })),
  }),
  thresholds: z.object({
    staleDays: z.number(),
    silentRoutineDays: z.number(),
    unusedConnectorDays: z.number(),
  }),
});

export const FactSchema = z.object({
  id: z.number(),
  subject: z.string(),
  predicate: z.string(),
  object: z.string(),
  validFrom: z.number(),
  validTo: z.number().nullable(),
  sourceRunId: z.string().nullable(),
  sourcePath: z.string().nullable(),
  createdAt: z.number(),
  /** When the fact was recorded (the same instant as `createdAt`; cerebro-memoria-confiavel, door 2). */
  recordedAt: z.number(),
  /** When it was found never to have been true; null while it stands. */
  retractedAt: z.number().nullable(),
  sourceLine: z.number().nullable(),
  /** `owner`, `run:<id>`, `mcp` or `unknown` (door 2). */
  author: z.string(),
  trust: z.enum(["usuario", "ferramenta", "inferido"]),
  proposalId: z.string().nullable(),
  /** The `files` row whose path is `sourcePath`, or null. */
  sourceFileId: z.number().nullable(),
});

/** The origins of a version of memory/ (.specs/features/cerebro-memoria-confiavel, door 4). */
export const VERSION_ORIGIN_VALUES = [
  "create",
  "save",
  "properties",
  "task",
  "review",
  "cleanup",
  "proposal",
  "restore",
  "guard",
  "external",
  "baseline",
  "removed",
  "import",
] as const;

/** A path relative to memory/, `/`-separated: not absolute, no `..`. */
const MemoryRelPath = z
  .string()
  .min(1)
  .max(4096)
  .refine((v) => !/^(\/|[A-Za-z]:|\\)/.test(v) && !v.split(/[\\/]/).includes(".."), {
    message: "a path relative to memory/, with /, and no ..",
  });

export const MemoryVersionSchema = z.object({
  id: z.number(),
  path: z.string(),
  at: z.number(),
  /** `owner`, `run:<id>`, `mcp`, `external` or `system`. */
  author: z.string(),
  origin: z.enum(VERSION_ORIGIN_VALUES),
  /** The bytes of the version; null for a `removed` one. */
  size: z.number().nullable(),
  sha256: z.string().nullable(),
  /** Whether the path holds a file now. */
  exists: z.boolean(),
});

/** A real calendar day as `YYYY-MM-DD`: `2026-02-30` is not one. */
export function isJournalDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

const journalDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD")
  .refine(isJournalDate, { message: "expected YYYY-MM-DD" });

// ---- the review inbox of what an agent writes (.specs/features/cerebro-memoria-confiavel, doors 5 to 7) ----

/** What an agent may propose (door 5). */
export const PROPOSAL_KIND_VALUES = [
  "consolidation",
  "memory_edit",
  "fact",
  "note_create",
  "note_save",
] as const;
/** Where a proposal stands; nothing expires on its own (door 5). */
export const PROPOSAL_STATUS_VALUES = ["pending", "accepted", "partial", "rejected", "superseded"] as const;
/** The trust the system gives what an agent proposes, from where it came (door 2, AC 56). */
export const TRUST_VALUES = ["usuario", "ferramenta", "inferido"] as const;
/** The four sections an `add` op writes to (the titles of MEMORY.md, cerebro-natureza door 3). */
export const MEMORY_OP_SECTIONS = ["Facts", "Decisions", "Open loops", "Reflections"] as const;
/** The bytes `artifacts/<runId>/proposal.json` may hold (door 6). */
export const PROPOSAL_FILE_MAX_BYTES = 262_144;
export const PROPOSAL_MAX_OPS = 200;

/** A file of memory/ an op comes from: `<path relative to memory/>[#<section>]`, never absolute. */
/**
 * A line break of any kind (`\n`, `\r`, vertical tab, form feed, NEL, U+2028, U+2029): what an op writes into
 * MEMORY.md is one line, or a second line would carry no `fonte::`, `autor::` nor `em::` (verification round 1, finding
 * 6).
 */
export const LINE_BREAK = /[\n\r\v\f\u0085\u2028\u2029]/;
const oneLine = { message: "one line: no line break" } as const;
const OpSource = z
  .string()
  .min(1)
  .max(4096)
  .refine((v) => !/^(\/|[A-Za-z]:|\\)/.test(v), { message: "a path relative to memory/, not absolute" })
  .refine((v) => !LINE_BREAK.test(v), oneLine);
const OpLine = z.number().int().min(1).optional();
const OpText = z
  .string()
  .min(1)
  .max(500)
  .refine((v) => !LINE_BREAK.test(v), oneLine);
/** A line of MEMORY.md as it is written, to be found exactly. */
const OpOldLine = z.string().min(1).max(4000);

/** One operation of a consolidation proposal (door 6). Unknown keys (a `trust` the agent writes, say) are dropped. */
export const ProposalOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add"),
    section: z.enum(MEMORY_OP_SECTIONS),
    text: OpText,
    source: OpSource,
    line: OpLine,
  }),
  z.object({ op: z.literal("supersede"), old: OpOldLine, text: OpText, source: OpSource, line: OpLine }),
  z.object({ op: z.literal("close_loop"), old: OpOldLine, on: journalDate, source: OpSource, line: OpLine }),
  z.object({
    op: z.literal("move_to_topic"),
    lines: z.array(OpOldLine).min(1).max(PROPOSAL_MAX_OPS),
    topic: z
      .string()
      .max(80)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "a topic slug: lower-case letters, digits and single hyphens"),
  }),
  z.object({
    op: z.literal("fact"),
    subject: z.string().min(1).max(2000),
    predicate: z.string().min(1).max(2000),
    object: z.string().min(1).max(2000),
    validFrom: z.number().int().optional(),
    validTo: z.number().int().optional(),
    source: OpSource,
    line: OpLine,
  }),
]);
export type ProposalOp = z.infer<typeof ProposalOpSchema>;

/** `artifacts/<runId>/proposal.json`, what a run of `consolidate-memory` leaves (door 6). */
export const ProposalFileSchema = z
  .object({
    v: z.literal(1),
    summary: z.string().max(2000),
    ops: z.array(ProposalOpSchema).max(PROPOSAL_MAX_OPS, `at most ${PROPOSAL_MAX_OPS} ops`),
  })
  .superRefine((file, ctx) => {
    file.ops.forEach((o, i) => {
      if (
        o.op === "fact" &&
        o.validTo !== undefined &&
        o.validFrom !== undefined &&
        o.validTo <= o.validFrom
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["ops", i, "validTo"],
          message: "validTo: must be after validFrom",
        });
      }
    });
  });
export type ProposalFile = z.infer<typeof ProposalFileSchema>;

/** A proposal as the inbox lists it (Surface). */
export const ProposalSummarySchema = z.object({
  /** `mp_` and 16 hex digits. */
  id: z.string(),
  kind: z.enum(PROPOSAL_KIND_VALUES),
  status: z.enum(PROPOSAL_STATUS_VALUES),
  /** `run:<id>` or `mcp`. */
  author: z.string(),
  runId: z.string().nullable(),
  createdAt: z.number(),
  summary: z.string(),
  opCount: z.number(),
});

/** A proposal with what it holds (`payload`: the file's `v`, `summary` and `ops`, the fact, the note) and its result. */
export const ProposalSchema = ProposalSummarySchema.extend({
  decidedAt: z.number().nullable(),
  payload: z.record(z.string(), z.unknown()),
  result: z.record(z.string(), z.unknown()).nullable(),
});

/** One operation of a proposal as the owner reviews it: its trust and whether it can be applied (AC 55, 56, 60). */
export const ProposalOpViewSchema = z.object({
  op: z.enum(["add", "supersede", "close_loop", "move_to_topic", "fact"]),
  /** `Facts`, `Decisions`, `Open loops`, `Reflections`, `Fact` or `Topic <slug>`; null when no section is known. */
  section: z.string().nullable(),
  text: z.string(),
  source: z.string().nullable(),
  line: z.number().nullable(),
  trust: z.enum(TRUST_VALUES),
  state: z.enum(["valid", "invalid", "conflict"]),
  /** Why an op is `invalid` or `conflict`. */
  reason: z.string().optional(),
});

/**
 * What accepting one fact of a proposal does to the facts that exist (cerebro-memoria-confiavel, Landing 21): worked out
 * by the planner `decide` asserts with, written nowhere. `closes` are the facts accepting closes (`valid_to` becomes `at`)
 * or retracts as never true (`retracted_at` becomes `at`); `refuses` the fact over the whole interval (accepting is `409
 * fact_overlap`); `unchanged` an identical open fact (nothing is written).
 */
export const FactEffectSchema = z.object({
  /** The index of the `fact` op in a consolidation; null for a `fact` proposal. */
  op: z.number().nullable(),
  subject: z.string(),
  predicate: z.string(),
  object: z.string(),
  validFrom: z.number(),
  validTo: z.number().nullable(),
  unchanged: z.number().nullable(),
  closes: z.array(
    z.object({
      id: z.number(),
      object: z.string(),
      validFrom: z.number(),
      validTo: z.number().nullable(),
      action: z.enum(["close", "retract"]),
      at: z.number(),
    }),
  ),
  refuses: z
    .object({
      id: z.number(),
      object: z.string(),
      validFrom: z.number(),
      validTo: z.number().nullable(),
      /** `covers`: it began before the new period and lasts beyond it; `starts_inside`: it begins inside the new closed period. */
      reason: z.enum(["covers", "starts_inside"]),
    })
    .nullable(),
  /** Why the fact cannot be asserted at all (a refusal of the fact itself). */
  error: z.string().optional(),
});
export type FactEffect = z.infer<typeof FactEffectSchema>;

const ProposalBodySchema = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("fact"),
      subject: z.string().min(1).max(2000),
      predicate: z.string().min(1).max(2000),
      object: z.string().min(1).max(2000),
      validFrom: z.number().int().optional(),
      validTo: z.number().int().optional(),
      sourceRunId: z.string().max(200).nullable().optional(),
      sourcePath: z.string().max(4096).nullable().optional(),
      sourceLine: z.number().int().optional(),
    }),
    z.object({
      kind: z.literal("note_create"),
      title: z.string().min(1).max(600),
      area: z.string().min(1).max(200).optional(),
      folder: z.string().min(1).max(1000).optional(),
      content: z.string().max(2_000_000).optional(),
      frontMatter: z.boolean().optional(),
      tags: z.array(z.string().max(100)).max(100).optional(),
    }),
    z.object({
      kind: z.literal("note_save"),
      path: z.string().min(1).max(4096),
      content: z.string().max(2_000_000),
      baseVersion: NoteVersionSchema,
    }),
  ])
  .superRefine((b, ctx) => {
    if (b.kind !== "fact") return;
    if (b.validTo !== undefined && b.validFrom !== undefined && b.validTo <= b.validFrom) {
      ctx.addIssue({ code: "custom", path: ["validTo"], message: "validTo: must be after validFrom" });
    }
    if (b.sourceLine !== undefined && (b.sourceLine < 1 || !b.sourcePath)) {
      ctx.addIssue({
        code: "custom",
        path: ["sourceLine"],
        message: "sourceLine: a line of sourcePath, from 1",
      });
    }
  });

const memoryScopeNote = "A run's own credential recalls from the memory folder only";
/** What `context` does to a read (.specs/features/cerebro-contextos, S2). */
const contextNote =
  "context=<id> limits it to the files of that work context, context=all (or none) is the whole index";

/**
 * A folder of the map (.specs/features/cerebro-organizar, doors 4 and 8): what the index knows of its direct children
 * and the state of its index note.
 */
const FolderMapSchema = z.object({
  /** The folder, absolute. */
  path: z.string(),
  /** Relative to its root, with `/` (`""` for an indexed root itself, `notes/<…>` under memory/). */
  rel: z.string(),
  /** Direct children the index knows, without `_index.md` and names starting with `.`. */
  children: z.number().int().min(0),
  /** `sha256:` of the sorted, newline-joined `d:<folder>` / `f:<file>` list of those children. */
  digest: NoteVersionSchema,
  /** The index note (`_index.md`), or null when there is none. */
  index: z.string().nullable(),
  /** The note's front matter `children-digest`, or null. */
  indexDigest: z.string().nullable(),
  /** `missing`: no index note; `fresh`: its `children-digest` is `digest`; `stale`: another one, or none. */
  state: z.enum(["missing", "stale", "fresh"]),
  /** Where the index note is or will be: inside the folder under memory/notes/, under memory/maps/<root slug>/ else. */
  indexPath: z.string(),
});

/** `memory`, or an absolute path (POSIX, or a Windows drive or share). */
const MapsRootQuery = z
  .string()
  .min(1)
  .max(4096)
  .refine((v) => v === "memory" || /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(v), {
    message: "root: memory, or an absolute path",
  });

/**
 * The guided cleanup (.specs/features/cerebro-faxina-guiada): what a scope holds, from the index rows alone, and what a
 * scan of it found. A scope is a work context (`context=<id>`) or a folder (`dir=<absolute path>`), never both and never
 * the whole index.
 */
export const CLEANUP_KIND_GROUPS = ["notes", "text", "pdf", "image", "code", "other"] as const;
/** The kinds of a finding, in the order the scan lists them (plan.md, Impact). */
export const CLEANUP_FINDING_KINDS = [
  "duplicate",
  "near-duplicate",
  "stale",
  "orphan",
  "broken-link",
  "empty-folder",
  "large-file",
  "untitled",
] as const;
/** What the owner may decide about a finding (door 3). */
export const CLEANUP_DECISIONS = ["keep", "archive", "merge", "snooze", "unsure"] as const;
export const CLEANUP_SCAN_STATES = ["running", "finished", "failed"] as const;
/** The phases of a scan, in order (door 6; the payload of `cleanup.progress` in `eventSchemas.ts` says the same). */
export const CLEANUP_PHASES = ["inventory", "signatures", "links", "findings"] as const;

/** `dir`: an absolute folder (POSIX, or a Windows drive or share). */
const CleanupDirField = z.string().min(1).max(4096).refine(isAbsolutePath, "dir: an absolute path");

const CleanupScopeSchema = z.union([
  z.object({ kind: z.literal("context"), id: z.string() }),
  z.object({ kind: z.literal("dir"), path: z.string() }),
]);

const countBytes = { count: z.number().int().min(0), bytes: z.number().int().min(0) };

const CleanupInventorySchema = z.object({
  scope: CleanupScopeSchema,
  /** The scope's indexed files that today's policy shows, and their bytes. */
  total: z.object(countBytes),
  /** Six groups by extension, always in the order of `CLEANUP_KIND_GROUPS`. */
  byKind: z.array(z.object({ kind: z.enum(CLEANUP_KIND_GROUPS), ...countBytes })),
  /** Up to 100 KiB, up to 1 MiB, up to `memory.cleanup.largeBytes`, and larger (`upTo` null). */
  bySize: z.array(z.object({ upTo: z.number().int().nullable(), ...countBytes })),
  /** Whole days since `mtime`: 0-30, 31-90, 91-365, and more than 365 (`to` null). */
  byAge: z.array(
    z.object({ from: z.number().int(), to: z.number().int().nullable(), count: z.number().int().min(0) }),
  ),
  /** The 10 folders below the scope's roots with the most bytes (their files' at any depth), most first. */
  topFolders: z.array(z.object({ path: z.string(), ...countBytes })),
  /**
   * Up to 12 groups, the largest first: one per first-level subfolder when the files lie under two or more, else the
   * connected components of the related-by-content edges scored 0.3 or more. `terms` are the top 3 shared terms.
   */
  clusters: z.array(
    z.object({
      kind: z.enum(["folder", "related"]),
      name: z.string(),
      /** The subfolder, for a `folder` group. */
      path: z.string().nullable(),
      count: z.number().int().min(0),
      terms: z.array(z.string()),
    }),
  ),
  /** The most recent `mtime` (ms) of the rows `total` counts, null when there are none ("última mudança há D dias"). */
  newest: z.number().nullable(),
});

const CleanupFindingSchema = z.object({
  /** `<kind>:` and the SHA-256 of the members' paths and hashes, sorted (door 3): a member that changes, changes it. */
  key: z.string(),
  kind: z.enum(CLEANUP_FINDING_KINDS),
  /** The files the finding is about (none for an `empty-folder`, whose folder is in `detail`). */
  files: z.array(
    z.object({
      id: z.number().int(),
      path: z.string(),
      size: z.number().int().min(0),
      mtime: z.number(),
      /** The bytes as the scan saw them. */
      sha256: z.string(),
    }),
  ),
  /** What the finding is, by kind: the estimate, the age, the date, the link, the folder, the size. */
  detail: z.object({
    /** `near-duplicate`: the estimated Jaccard similarity of the two texts' 5-word shingles. */
    similarity: z.number().optional(),
    /** `stale`: whole days since `mtime` or since `lastReviewed`, as `since` says. */
    ageDays: z.number().int().optional(),
    since: z.enum(["mtime", "last_reviewed"]).optional(),
    lastReviewed: z.string().optional(),
    /** `broken-link`: the target as the note writes it, the line, and the kind of link. */
    target: z.string().optional(),
    line: z.number().int().optional(),
    linkKind: z.enum(["markdown-link", "wikilink"]).optional(),
    /** `empty-folder`: the folder. */
    folder: z.string().optional(),
    /** `large-file`: its bytes and the bound it passed. */
    bytes: z.number().int().optional(),
    limit: z.number().int().optional(),
  }),
  suggested: z.enum(CLEANUP_DECISIONS),
});

const CleanupScanSchema = z.object({
  scanId: z.string(),
  scope: CleanupScopeSchema,
  status: z.enum(CLEANUP_SCAN_STATES),
  /** The phase the scan is in (the last one it reached, once it ended). */
  phase: z.enum(CLEANUP_PHASES),
  /** Why a `failed` scan stopped; null otherwise. */
  code: z.string().nullable(),
  startedAt: z.number(),
  finishedAt: z.number().nullable(),
  /** The findings once the scan finished (none while it runs or after it failed). */
  findings: z.array(CleanupFindingSchema),
  /** How many findings a stored decision hid. */
  decided: z.number().int().min(0),
});

/** Why an apply or an undo left a file where it was (AC 28, AC 29, AC 32). */
const CLEANUP_SKIP_REASONS = ["changed", "missing", "exists", "forbidden_path"] as const;
const CleanupSkippedSchema = z.array(z.object({ path: z.string(), reason: z.enum(CLEANUP_SKIP_REASONS) }));
const CleanupMovesSchema = z.array(z.object({ from: z.string(), to: z.string() }));

const CleanupDecisionsBody = z.object({
  scanId: z.string().min(1).max(64),
  decisions: z
    .array(
      z.object({
        /** A finding's key, as the scan reported it. */
        key: z.string().min(1).max(200),
        decision: z.enum(CLEANUP_DECISIONS),
        /** `merge`: the member that stays. */
        keepFileId: z.number().int().optional(),
        /** `snooze`: until when, in milliseconds since the epoch (later than now). */
        until: z.number().int().optional(),
      }),
    )
    .min(1)
    .max(5000),
});

const cleanupScanStale = err(409, "scan_stale", "A newer scan of the same scope replaced this one");
const cleanupRestoreInProgress = err(
  409,
  "restore_in_progress",
  "A restore holds the home; try again when it has finished",
);

const cleanupScopeRequired = err(
  400,
  "scope_required",
  "Neither context nor dir names a scope (context=all is the whole index), or dir is not a folder inside an enabled indexed folder or memory/",
);

// ---- reviews (.specs/features/cerebro-natureza, doors 4 and 6) ---------------------------------------------------

/** A local day, `AAAA-MM-DD`. */
const DaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const ReviewItemSchema = z.object({
  path: z.string(),
  name: z.string(),
  natureza: NaturezaSchema,
  /** The note's `type`, as written; null without one. */
  type: z.string().nullable(),
  escopo: EscopoSchema,
  /** The later of the header's `last_reviewed` and the stored decision; null when neither exists. */
  lastReviewed: DaySchema.nullable(),
  /** The day the review fell (or falls) due; null for a file with no cadence. */
  dueSince: DaySchema.nullable(),
  /** A note of memory/ the decisions may write; the others keep the decision in the database. */
  editable: z.boolean(),
  mtime: z.number(),
  /** `kind=unclassified` only: the nature the text suggests, never written (AC 47, AC 48). */
  suggested: NaturezaSchema.optional(),
});

/** One file's stored review decisions (door 6), as a decision answers it and `restore` takes it back. */
const ReviewStateSchema = z.object({
  lastReviewed: z.number().int().nullable(),
  snoozeUntil: z.number().int().nullable(),
  never: z.union([z.literal(0), z.literal(1)]),
});

const REVIEW_ACTIONS = ["keep", "snooze", "never", "abandon", "became_fact", "classify", "restore"] as const;

/** The weekly review (.specs/features/cerebro-rituais, doors 1 to 3). */
const LOOP_ACTIONS = ["close", "keep", "someday", "project", "task", "restore"] as const;
const LOOP_STATES = ["closed", "keep", "someday", "project", "task"] as const;

/** An open loop: one per normalized text, with its oldest day and every place it is written. */
const LoopItemSchema = z.object({
  /** The SHA-256 hex of the normalized text (door 1). */
  key: z.string(),
  text: z.string(),
  day: DaySchema,
  ageDays: z.number().int(),
  sources: z.array(z.object({ path: z.string(), line: z.number().int() })),
});

/** One stored loop decision, as a decision answers it in `previous` and `restore` takes it back. */
const LoopDecisionSchema = z.object({
  action: z.enum(LOOP_STATES),
  /** The Monday of the local week it was stored in. */
  week: DaySchema,
  /** The note a `project` made or a `task` was added to. */
  target: z.string().nullable(),
  decidedAt: z.number().int(),
});

const ProjectHealthSchema = z.enum(["done", "paused", "behind", "due_today", "in_review", "on_track"]);

/** A `type: project` note of the weekly review (AC 16, G20). */
const WeeklyProjectSchema = z.object({
  path: z.string(),
  title: z.string(),
  status: z.string().nullable(),
  due: DaySchema.nullable(),
  health: ProjectHealthSchema,
  /** The first unchecked task of the note (door 3), or null. */
  nextAction: z.object({ line: z.number().int(), text: z.string() }).nullable(),
  lastReviewed: DaySchema.nullable(),
  /** The last review day plus the cadence; null for `review_every: never`. */
  reviewBy: DaySchema.nullable(),
  reviewDue: z.boolean(),
  /** A note of memory/ the screen may write; the others keep the decision in the database. */
  editable: z.boolean(),
  /** The version of the note when listed, which the screen sends as `baseVersion`; null when not editable. */
  version: NoteVersionSchema.nullable(),
});

/** The week's numbers (AC 51, G22): loop decisions stored, projects reviewed, files archived. */
const WeekCountsSchema = z.object({
  loops: z.number().int().min(0),
  projects: z.number().int().min(0),
  archived: z.number().int().min(0),
});

const weekMismatch = err(
  409,
  "week_mismatch",
  "week is not the Monday of the current local week; nothing was written",
);

const TaskWrittenSchema = z.object({
  path: z.string(),
  version: NoteVersionSchema,
  task: z.object({ line: z.number(), done: z.boolean(), text: z.string() }),
});

// ---- cerebro-perguntar, doors 1 and 3: an ask, its scope and its answer -------------------------------------------

/** The bounds of door 1: the question and the owner's take, after `trim`. */
export const ASK_QUESTION_MIN = 3;
export const ASK_QUESTION_MAX = 500;
export const ASK_TAKE_MIN = 20;
export const ASK_TAKE_MAX = 4000;
/** `scope.kind: "notes"` names 1 to 20 files (AC 21, AC 22). */
export const ASK_NOTES_MAX = 20;
/** `artifacts/<run>/answer.json` is read up to this many bytes (door 3). */
export const ASK_ANSWER_MAX_BYTES = 65_536;
export const ASK_MODES = ["direct", "reason_first"] as const;
export const PROVOCATION_KINDS = ["contradiz", "complica", "falta"] as const;
/** The natures a citation is labelled with (door 3): read from the index, never from the answer. */
export const LABELLED_NATUREZAS = ["plano", "hipotese", "opiniao"] as const;

/** What an ask is about (AC 17-23): the whole brain, a work context, a folder, or some notes. */
export const AskScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }),
  z.object({ kind: z.literal("context"), id: z.string().min(1).max(64) }),
  z.object({ kind: z.literal("folder"), path: z.string().min(1).max(4096) }),
  z.object({
    kind: z.literal("notes"),
    paths: z.array(z.string().min(1).max(4096)).min(1).max(ASK_NOTES_MAX),
  }),
]);
export type AskScope = z.infer<typeof AskScopeSchema>;
export type AskMode = (typeof ASK_MODES)[number];

/** A citation as the skill writes it: a file of the index and a heading of it. */
const AskFileCitationSchema = z.object({
  path: z.string().min(1, "citation.path is required").max(4096),
  section: z
    .string({ error: (i) => (i.input === undefined ? "citation.section is required" : undefined) })
    .min(1, "citation.section is required")
    .max(200),
});
const AskFileItemSchema = z.object({
  text: z.string().min(1, "an item's text is required").max(400, "an item's text has at most 400 characters"),
  citations: z
    .array(AskFileCitationSchema)
    .min(1, "an item cites 1 to 3 sections")
    .max(3, "an item cites 1 to 3 sections"),
});

/**
 * What the skill writes to `artifacts/<run>/answer.json` (door 3). The schema is tolerant as the question dashboard's
 * is: an unknown key is dropped. The host refuses the whole answer when any rule fails (`checkAskAnswer`).
 */
export const AskAnswerFileSchema = z.object({
  v: z.literal(1, { error: "v must be 1" }),
  paragraphs: z
    .array(
      z.object({
        text: z
          .string()
          .min(1, "a paragraph's text is required")
          .max(1200, "a paragraph's text has at most 1200 characters"),
        citations: z
          .array(AskFileCitationSchema)
          .min(1, "a paragraph cites 1 to 6 sections")
          .max(6, "a paragraph cites 1 to 6 sections"),
      }),
    )
    .min(1, "1 to 8 paragraphs")
    .max(8, "1 to 8 paragraphs"),
  takeFeedback: z
    .object({
      agrees: z.array(AskFileItemSchema).default([]),
      disagrees: z.array(AskFileItemSchema).default([]),
      missing: z.array(AskFileItemSchema).default([]),
    })
    .optional(),
  provocation: z
    .object({
      kind: z.enum(PROVOCATION_KINDS, {
        error: "provocation.kind is contradiz, complica or falta",
      }),
      text: z
        .string()
        .min(1, "provocation.text is required")
        .max(300, "provocation.text has at most 300 characters"),
      citation: AskFileCitationSchema,
    })
    .optional(),
});
export type AskAnswerFile = z.infer<typeof AskAnswerFileSchema>;

/** A citation as the host returns it: the index row's path, its name and id, and its nature when it is labelled. */
export const AskCitationSchema = z.object({
  path: z.string(),
  section: z.string(),
  name: z.string(),
  fileId: z.number().int(),
  natureza: z.enum(LABELLED_NATUREZAS).optional(),
});
const AskItemSchema = z.object({ text: z.string(), citations: z.array(AskCitationSchema) });
export const AskAnswerSchema = z.object({
  paragraphs: z.array(AskItemSchema),
  takeFeedback: z
    .object({
      agrees: z.array(AskItemSchema),
      disagrees: z.array(AskItemSchema),
      missing: z.array(AskItemSchema),
    })
    .optional(),
  provocation: z
    .object({ kind: z.enum(PROVOCATION_KINDS), text: z.string(), citation: AskCitationSchema })
    .optional(),
});
export type AskAnswer = z.infer<typeof AskAnswerSchema>;

/** An ask's status (door 1): its run's, and once the run is done, its answer's verdict. */
export const ASK_STATUSES = ["running", "answered", "refused", "failed"] as const;
export type AskStatus = (typeof ASK_STATUSES)[number];

const AskListItemSchema = z.object({
  id: z.string(),
  question: z.string(),
  mode: z.enum(ASK_MODES),
  scope: AskScopeSchema,
  status: z.enum(ASK_STATUSES),
  startedAt: z.number(),
  finishedAt: z.number().optional(),
});

/** The kinds of an entity (.specs/features/cerebro-entidades-resumos, door 2) and what the owner may ask of them (door 3). */
const ENTITY_KIND_VALUES = ["perfil", "projeto", "tag", "termo"] as const;
const ENTITY_CORRECTION_ACTIONS = [
  "merge",
  "separate",
  "ignore",
  "rename",
  "undo",
  "accept",
  "reject",
] as const;
const entitiesDisabled = err(409, "entities_disabled", "memory.entities.enabled is off");
const EntityItemSchema = z.object({
  /** `<kind>:<normalized canonical name>`. */
  key: z.string(),
  kind: z.enum(ENTITY_KIND_VALUES),
  name: z.string(),
  aliases: z.array(z.string()),
  files: z.number().int().min(0),
  mentions: z.number().int().min(0),
});
const EntityCorrectionSchema = z.object({
  id: z.number().int(),
  action: z.enum(["merge", "separate", "ignore", "rename", "add", "reject"]),
  /** The normalized names it is kept by. */
  names: z.array(z.string()),
  name: z.string().optional(),
  createdAt: z.number(),
  undoneAt: z.number().nullable(),
});
const EntityDetailSchema = z.object({
  key: z.string(),
  kind: z.enum(ENTITY_KIND_VALUES),
  name: z.string(),
  aliases: z.array(z.string()),
  /** The home note (`type: profile` or `project`), when the caller sees it. */
  home: z.object({ fileId: z.number().int(), path: z.string() }).optional(),
  mentions: z.array(
    z.object({
      fileId: z.number().int(),
      path: z.string(),
      name: z.string(),
      line: z.number().int().min(1),
      proof: z.enum(["nota", "link", "tag", "termo", "nome"]),
      /** At most 160 characters of the line, around the name. */
      excerpt: z.string(),
    }),
  ),
  /** The entities it shares files with, by files in common, at most 10. */
  related: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      kind: z.enum(ENTITY_KIND_VALUES),
      shared: z.number().int().min(1),
    }),
  ),
  duplicates: z.array(z.object({ key: z.string(), name: z.string(), similarity: z.number() })),
  corrections: z.array(EntityCorrectionSchema),
});

/** A summary's scope (.specs/features/cerebro-entidades-resumos, door 6): an area of `settings.areas` or a work context. */
const SUMMARY_SCOPE_KINDS = ["area", "context"] as const;
const SummaryScopeInSchema = z.object({
  kind: z.enum(SUMMARY_SCOPE_KINDS),
  /** The area's name, or the context's id. */
  id: z.string().min(1).max(200),
});
const SummaryScopeSchema = SummaryScopeInSchema.extend({
  /** The area's name, or the context's name. */
  name: z.string(),
});
/** A summary's state (door 6): none accepted, accepted with every source as it was, or accepted and old. */
const SUMMARY_STATES = ["missing", "fresh", "stale"] as const;
const SummaryChangesSchema = z.object({
  /** Sources whose size or mtime changed and whose SHA-256 changed too. */
  changed: z.number().int().min(0),
  /** Sources gone from the index or from the scope. */
  removed: z.number().int().min(0),
  /** Files of the scope, not sources, whose mtime is after the run's start. */
  added: z.number().int().min(0),
});
const scopeNotFound = err(
  404,
  "scope_not_found",
  "The area is not in settings.areas, or the context id names none",
);
const SummaryListItemSchema = z.object({
  scope: SummaryScopeSchema,
  state: z.enum(SUMMARY_STATES),
  /** The start of the run that wrote the current summary. */
  generatedAt: z.number().optional(),
  changes: SummaryChangesSchema.optional(),
  /** Whether the newest run of the scope is still open. */
  running: z.boolean(),
  /** Why the newest run of the scope, when it is not the current one, gave no summary. */
  lastError: z.string().optional(),
});
const SummaryDetailSchema = SummaryListItemSchema.extend({
  paragraphs: z
    .array(
      z.object({
        text: z.string(),
        citations: z.array(
          z.object({
            path: z.string(),
            section: z.string(),
            name: z.string(),
            fileId: z.number().int(),
            natureza: z.enum(LABELLED_NATUREZAS).optional(),
          }),
        ),
      }),
    )
    .optional(),
  /** The sources the current summary read, as the caller sees them, each as it is today. */
  sources: z.array(
    z.object({
      fileId: z.number().int().optional(),
      path: z.string(),
      name: z.string(),
      state: z.enum(["same", "changed", "removed"]),
    }),
  ),
  run: z
    .object({
      id: z.string(),
      provider: z.string(),
      startedAt: z.number(),
      finishedAt: z.number().optional(),
    })
    .optional(),
});

/**
 * An AI suggestion of an entity (.specs/features/cerebro-entidades-resumos, door 9): what a run of `brain-entities`
 * proposed and today's check let through, with each line that proves it; it counts only once the owner accepts it.
 */
const SuggestionItemSchema = z.object({
  /** `<run id>:<place in entities.json>`, what `accept` and `reject` name. */
  id: z.string(),
  kind: z.enum(["perfil", "projeto", "termo"]),
  name: z.string(),
  aliases: z.array(z.string()),
  /** The key of the entity the suggestion would join, for a merge. */
  mergeWith: z.string().optional(),
  evidence: z.array(
    z.object({
      fileId: z.number().int(),
      path: z.string(),
      line: z.number().int().min(1),
      /** At most 160 characters of the line, around the name. */
      excerpt: z.string(),
    }),
  ),
  state: z.enum(["pending"]),
});
const SuggestionBatchSchema = z.object({
  /** The run of brain-entities. */
  id: z.string(),
  status: RunStatusSchema,
  startedAt: z.number(),
  finishedAt: z.number().optional(),
  /** Why the batch gave no suggestion: its run ended otherwise than done, wrote no entities.json, or was refused whole. */
  reason: z.string().optional(),
});

const AskDetailSchema = z.object({
  id: z.string(),
  question: z.string(),
  mode: z.enum(ASK_MODES),
  take: z.string().optional(),
  scope: AskScopeSchema,
  status: z.enum(ASK_STATUSES),
  answer: AskAnswerSchema.optional(),
  reason: z.string().optional(),
  run: z.object({ provider: z.string(), startedAt: z.number(), finishedAt: z.number().optional() }),
});

const askBody = z
  .object({
    question: z.string(),
    mode: z.enum(ASK_MODES),
    take: z.string().optional(),
    scope: AskScopeSchema,
  })
  .superRefine((b, ctx) => {
    const question = b.question.trim();
    if (question.length < ASK_QUESTION_MIN || question.length > ASK_QUESTION_MAX) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["question"],
        message: `question: ${ASK_QUESTION_MIN} to ${ASK_QUESTION_MAX} characters`,
      });
    }
    const take = b.take?.trim() ?? "";
    if (b.mode === "reason_first" && (take.length < ASK_TAKE_MIN || take.length > ASK_TAKE_MAX)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["take"],
        message: `take: ${ASK_TAKE_MIN} to ${ASK_TAKE_MAX} characters in reason_first`,
      });
    }
    if (b.mode === "direct" && take !== "") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["take"], message: "take: only in reason_first" });
    }
  });

// ---- routes ----------------------------------------------------------------------------------------------------

export const memoryRoutes = {
  "memory.status": route({
    method: "GET",
    path: "/api/memory/status",
    summary: `The last index run and the facets of the index (areas, extensions, tags); ${contextNote}`,
    tag: "memory",
    scope: "monitor",
    query: z.object({ context: ContextQuery }),
    responses: {
      200: z.object({
        lastIndex: z.object({ at: z.number(), stats: IndexStatsSchema }).nullable(),
        facets: z.object({
          areas: z.array(AreaCountSchema),
          exts: z.array(ExtCountSchema),
          tags: z.array(TagCountSchema),
          total: z.number(),
        }),
        indexing: IndexingStatusSchema,
        semantic: SemanticStatusSchema,
      }),
    },
    errors: [contextNotFound],
  }),
  "memory.embedder": route({
    method: "GET",
    path: "/api/memory/embedder",
    summary:
      "The model catalog of the local search (.specs/features/cerebro-busca-significado, door 8): each model with its license and its state in the home, whether this computer can run them, and the embedder in use",
    tag: "memory",
    scope: "owner",
    responses: {
      200: z.object({
        /** The catalog id in `memory.embeddings.local.model` while the provider is `local`, on or off (G23); else null. */
        active: z.string().nullable(),
        platform: z.object({ ok: z.boolean(), reason: z.literal("platform_unsupported").optional() }),
        /** One per catalog entry, in its order. */
        models: z.array(
          z.object({
            id: z.string(),
            kind: z.enum(["embedder", "reranker"]),
            name: z.string(),
            /** The sum of its files. */
            bytes: z.number().int(),
            /** Embedders only: the length of one vector. */
            dimensions: z.number().int().optional(),
            license: z.object({ name: z.string(), acceptRequired: z.boolean() }),
            state: ModelStateSchema,
            /** While `downloading`: bytes written and the sum of the files. */
            progress: z.object({ done: z.number().int(), total: z.number().int() }).optional(),
            /** While `failed`: `checksum`, `host_not_allowed` or `network: <message>`. */
            reason: z.string().optional(),
          }),
        ),
      }),
    },
  }),
  "memory.embedder.action": route({
    method: "POST",
    path: "/api/memory/embedder",
    summary:
      "Download (with the license accepted when it asks), cancel or remove a catalog model, or embed one fixed phrase through the configured provider (.specs/features/cerebro-busca-significado, door 8); one download at a time",
    tag: "memory",
    scope: "owner",
    body: z
      .object({
        action: z.enum(["install", "cancel", "remove", "test"]),
        /** A catalog id: required to `install` and `remove`. */
        id: z.string().min(1).max(200).optional(),
        /** `true` accepts the model's license; a model whose license asks for it is not downloaded without it. */
        acceptTerms: z.boolean().optional(),
      })
      .refine((body) => (body.action !== "install" && body.action !== "remove") || body.id !== undefined, {
        message: "id is required to install or remove a model",
        path: ["id"],
      }),
    responses: {
      200: z.object({
        /** The state of the model the action is about (`absent` when there is none). */
        state: ModelStateSchema,
        /** That model's id, when there is one. */
        model: z.string().optional(),
        /** `test`: the fixed phrase embedded once, or the kind of failure. */
        test: z
          .object({
            ok: z.boolean(),
            dimensions: z.number().int().optional(),
            ms: z.number().optional(),
            kind: z.string().optional(),
          })
          .optional(),
      }),
    },
    errors: [
      err(
        400,
        "terms_not_accepted",
        "The model's license asks to be accepted (acceptTerms: true); nothing was downloaded",
      ),
      err(404, "model_not_found", "No model of the catalog has this id"),
      err(409, "local_unavailable", "This computer has no runtime for local models; nothing was downloaded"),
      err(409, "model_in_use", "The model is the embedder the settings name; nothing was deleted"),
      err(409, "download_in_progress", "A model is downloading; one at a time"),
    ],
  }),
  "memory.index": route({
    method: "POST",
    path: "/api/memory/index",
    summary: "Index every granted folder (chunked; progress arrives as index.* events)",
    tag: "memory",
    scope: "owner",
    responses: { 200: z.object({ stats: IndexStatsSchema }) },
    errors: [
      err(
        409,
        "index_scan_incomplete",
        "The scan could not read a folder it needs; the previous index is kept",
      ),
      err(
        409,
        "index_cancelled",
        "The pass was cancelled (POST /api/memory/index/cancel); what it had committed stays",
      ),
      err(409, "restore_in_progress", "A restore holds the home; no pass starts until it has finished"),
      err(
        503,
        "index_worker_crashed",
        "The index worker died or broke the protocol; the previous index is kept",
      ),
      err(
        503,
        "index_worker_out_of_memory",
        "The index worker ran past its memory limit; the previous index is kept",
      ),
    ],
  }),
  "memory.index.cancel": route({
    method: "POST",
    path: "/api/memory/index/cancel",
    summary: "Stop the index pass that runs, at its next block; what it had committed stays",
    tag: "memory",
    scope: "owner",
    responses: { 200: z.object({ cancelled: z.boolean(), runId: z.string().nullable() }) },
  }),
  "memory.search": route({
    method: "GET",
    path: "/api/memory/search",
    summary: `Full-text search over the index; with the semantic search on, the words and the vectors fused (mode auto, text or semantic); ${contextNote}`,
    tag: "memory",
    scope: "content",
    query: z.object({
      q: z.string().default(""),
      mode: z.enum(["auto", "text", "semantic"]).optional(),
      area: z.string().optional(),
      ext: z.string().optional(),
      dir: z.string().optional(),
      tag: z.string().optional(),
      modifiedAfter: z.coerce.number().optional(),
      limit: z.coerce.number().int().min(1).max(200).optional(),
      context: ContextQuery,
      /** Only files of these natures / scopes, comma-separated (cerebro-natureza, AC 8 and 9). */
      natureza: NaturezaQuery,
      escopo: EscopoQuery,
    }),
    responses: { 200: z.array(SearchHitSchema) },
    errors: [
      contextNotFound,
      err(
        409,
        "semantic_disabled",
        "mode=semantic while memory.embeddings is off or has no endpoint it may use",
      ),
    ],
  }),
  "memory.graph": route({
    method: "GET",
    path: "/api/memory/graph",
    summary: `Files and their links for the visual second brain; ${contextNote}`,
    tag: "memory",
    scope: "content",
    query: z.object({
      area: z.string().optional(),
      dir: z.string().optional(),
      q: z.string().optional(),
      maxNodes: z.coerce.number().int().min(10).max(4000).optional(),
      related: QueryFlag,
      context: ContextQuery,
    }),
    responses: { 200: GraphDataSchema },
    errors: [contextNotFound],
  }),
  "memory.related": route({
    method: "GET",
    path: "/api/memory/related",
    summary: `The files linked to one indexed file, and why; ${contextNote}`,
    tag: "memory",
    scope: "content",
    query: z.object({ id: z.coerce.number().int(), context: ContextQuery }),
    responses: { 200: z.array(z.object({ file: FileRowSchema, why: z.string() })) },
    errors: [notFound("The file, or the file in the work context"), contextNotFound],
  }),
  "memory.links": route({
    method: "GET",
    path: "/api/memory/links",
    summary:
      "Who points at an indexed file (backlinks) and where its own links lead, broken ones included; the file by its id or by its path (p, absolute or relative to memory/), exactly one",
    tag: "memory",
    scope: "content",
    // cerebro-perguntar, door 4: `p` names the file by its path, for the MCP's `links`; both or neither is `400 validation`.
    query: z.object({ id: z.coerce.number().int().optional(), p: z.string().min(1).optional() }),
    responses: {
      200: z.object({
        file: FileRowSchema,
        backlinks: z.array(BacklinkSchema),
        outgoing: z.array(OutgoingLinkSchema),
      }),
    },
    errors: [notFound("The file")],
  }),
  "memory.preview": route({
    method: "GET",
    path: "/api/memory/preview",
    summary: "A text preview of a file inside the granted folders",
    tag: "memory",
    scope: "content",
    query: z.object({ p: z.string() }),
    responses: { 200: PreviewResultSchema },
    errors: [
      err(
        404,
        "source_missing",
        "The source was moved or removed: refresh the index and select an existing file",
      ),
      // cerebro-memoria-confiavel, AC 92: what a paired device is answered for a file hidden from it or not there.
      notFound("For a paired device: a file in a folder hidden from it, or one that does not exist"),
    ],
  }),
  "memory.open": route({
    method: "POST",
    path: "/api/memory/open",
    summary: "Open a document or folder with the operating system's default application",
    tag: "memory",
    scope: "owner",
    body: z.object({ p: z.string() }),
    responses: { 200: z.object({ opened: z.string() }) },
    errors: [
      err(
        415,
        "unsupported_type",
        "Only documents, media and folders open from here; an executable or an app bundle is refused",
      ),
    ],
  }),
  "memory.note": route({
    method: "GET",
    path: "/api/memory/note",
    summary: "A note's whole text and its version, for editing; `editable` says whether it can be saved",
    tag: "memory",
    scope: "content",
    query: z.object({ p: z.string().min(1) }),
    responses: { 200: NoteReadSchema },
    errors: [
      err(
        403,
        "forbidden_path",
        "The path is outside the granted folders or inside the home's config/ or logs/",
      ),
      err(404, "not_a_file", "The path names something that is not a regular file"),
      err(404, "note_missing", "The file does not exist"),
      // cerebro-memoria-confiavel, AC 92: what a paired device is answered for a note hidden from it or not there; and
      // cerebro-perguntar, door 5, the MCP's note_read reading as agents.
      notFound(
        "For a paired device, or mordomo mcp reading as agents: a note in a folder hidden from it, or one that does not exist",
      ),
      err(
        413,
        "note_too_large",
        "The note is larger than the editing limit; the preview still shows its start",
      ),
    ],
  }),
  "memory.notes.create": route({
    method: "POST",
    path: "/api/memory/notes",
    summary:
      "Create a Markdown note under memory/notes (an area gives it a folder); a name that exists gets -2, -3…",
    tag: "memory",
    scope: "owner",
    body: z.object({
      title: z.string().min(1).max(600),
      area: z.string().min(1).max(200).optional(),
      /** A folder under memory/notes (up to 4 levels, each made a name as a note's title is); made when missing. */
      folder: z.string().min(1).max(1000).optional(),
      content: z.string().max(2_000_000).optional(),
      frontMatter: z.boolean().optional(),
      tags: z.array(z.string().max(100)).max(100).optional(),
    }),
    responses: { 201: NoteWrittenSchema },
    errors: [
      err(400, "unknown_area", "The area is not one of the areas in the settings"),
      err(403, "forbidden_path", "A link on the way or a private file would be written through"),
      err(409, "note_exists", "Ninety-nine notes already have this name"),
      err(
        409,
        "structure_fixed",
        "memory.notes.fixedStructure is on and the note would make a folder or go straight into memory/notes/",
      ),
      err(413, "note_too_large", "The note is larger than the editing limit"),
    ],
  }),
  "memory.notes.properties": route({
    method: "PUT",
    path: "/api/memory/notes/properties",
    summary:
      "Change, add or remove properties of a note's front matter, only if it is still the version the caller read (baseVersion); every other byte is kept",
    tag: "memory",
    scope: "owner",
    body: z.object({
      path: z.string().min(1),
      baseVersion: NoteVersionSchema,
      set: z
        .record(z.string(), z.union([z.string().max(4000), z.array(z.string().max(4000)).max(1000)]))
        .optional(),
      remove: z.array(z.string().max(200)).max(1000).optional(),
    }),
    responses: { 200: NoteWrittenSchema.extend({ properties: z.array(PropertySchema) }) },
    errors: [
      err(403, "forbidden_path", "A link on the way or a private file would be written through"),
      err(
        403,
        "note_not_editable",
        "Not a .md file under memory/, or a file the engine generates (ROUTER.md, areas/, journal/, contexts/)",
      ),
      err(404, "not_a_file", "The path names something that is not a regular file"),
      err(404, "note_missing", "The note does not exist"),
      err(409, "edit_conflict", "The file changed after it was read; nothing was written"),
      err(
        409,
        "front_matter_unreadable",
        "The front matter is longer than 4 096 bytes or has no closing ---; nothing was written",
      ),
      err(413, "note_too_large", "The note is larger than the editing limit"),
    ],
  }),
  "memory.tasks.save": route({
    method: "PUT",
    path: "/api/memory/tasks",
    summary:
      "Check or uncheck one Markdown task of a note under memory/ (.specs/features/cerebro-paineis, AC 48 to AC 50), only if the note is still the version the caller read: only the box of that line changes",
    tag: "memory",
    scope: "owner",
    body: z.object({
      path: z.string().min(1),
      line: z.number().int().min(1),
      done: z.boolean(),
      baseVersion: NoteVersionSchema,
    }),
    responses: {
      200: z.object({
        path: z.string(),
        version: NoteVersionSchema,
        task: z.object({ line: z.number(), done: z.boolean(), text: z.string() }),
      }),
    },
    errors: [
      err(403, "forbidden_path", "A link on the way or a private file would be written through"),
      err(
        403,
        "note_not_editable",
        "Not a .md file under memory/, or a file the engine generates (ROUTER.md, areas/, journal/, contexts/)",
      ),
      err(404, "not_a_file", "The path names something that is not a regular file"),
      err(404, "note_missing", "The note does not exist"),
      err(
        409,
        "edit_conflict",
        "The file changed after it was read, or the line holds no task any more; nothing was written",
      ),
      err(413, "note_too_large", "The note is larger than the editing limit"),
    ],
  }),
  "memory.notes.save": route({
    method: "PUT",
    path: "/api/memory/notes",
    summary: "Replace a note, only if it is still the version the caller read (baseVersion)",
    tag: "memory",
    scope: "owner",
    body: z.object({
      path: z.string().min(1),
      content: z.string().max(2_000_000),
      baseVersion: NoteVersionSchema,
    }),
    responses: { 200: NoteWrittenSchema },
    errors: [
      err(403, "forbidden_path", "A link on the way or a private file would be written through"),
      err(
        403,
        "note_not_editable",
        "Not a .md file under memory/, or a file the engine generates (ROUTER.md, areas/, journal/)",
      ),
      err(404, "note_missing", "The note does not exist any more; it is not created"),
      err(409, "edit_conflict", "The file changed after it was read; nothing was written"),
      err(413, "note_too_large", "The note is larger than the editing limit"),
    ],
  }),
  "memory.maps": route({
    method: "GET",
    path: "/api/memory/maps",
    summary:
      "The folders of the indexed roots and of memory/notes/ with the digest of their children and the state of their index note (missing, stale, fresh); a run's own credential sees only memory/notes/ and the folders the run was handed",
    tag: "memory",
    scope: "content",
    query: z.object({ root: MapsRootQuery.optional() }),
    responses: { 200: z.object({ folders: z.array(FolderMapSchema) }) },
    errors: [notFound("The indexed root (or, for a run's credential, a folder the run was handed)")],
  }),
  "memory.tree": route({
    method: "GET",
    path: "/api/memory/tree",
    summary: `One level of the notes tree, from the index rows only (no file is opened): the roots, the subfolders with their count, the files, and the folder's index note; ${contextNote}`,
    tag: "memory",
    scope: "content",
    query: z.object({
      context: ContextQuery,
      /** A root, absolute: memory/, an enabled indexed folder, or (with a context) one of its roots. */
      root: z.string().min(1).max(4096).optional(),
      /** The folder, relative to the root (`""`, the default, is the root). */
      dir: z.string().max(4096).optional(),
      sort: z.enum(["name", "updated"]).optional(),
    }),
    responses: { 200: MemoryTreeSchema },
    errors: [
      err(400, "unknown_root", "The root is not memory/, an enabled indexed folder or a root of the context"),
      notFound("An indexed row under the folder (dir)"),
      contextNotFound,
    ],
  }),
  "memory.cleanup.inventory": route({
    method: "GET",
    path: "/api/memory/cleanup/inventory",
    summary:
      "What a work context or a folder holds, from the index rows only (no file is opened): totals, kinds, sizes, ages, the largest folders and the groups",
    tag: "memory",
    scope: "content",
    query: z.object({ context: ContextQuery, dir: CleanupDirField.optional() }),
    responses: { 200: CleanupInventorySchema },
    errors: [cleanupScopeRequired, contextNotFound],
  }),
  "memory.cleanup.scans.start": route({
    method: "POST",
    path: "/api/memory/cleanup/scans",
    summary:
      "Start a scan of a work context or a folder for what asks a decision (duplicates, near-duplicates, stale, orphans, broken links, empty folders, large files, untitled notes); progress arrives as cleanup.* events",
    tag: "memory",
    scope: "owner",
    body: z.object({ context: z.string().min(1).max(64).optional(), dir: CleanupDirField.optional() }),
    responses: { 202: z.object({ scanId: z.string() }) },
    errors: [
      cleanupScopeRequired,
      contextNotFound,
      err(409, "scan_running", "A scan of the same scope is running; the message names its scanId"),
      err(409, "restore_in_progress", "A restore holds the home; no scan starts until it has finished"),
    ],
  }),
  "memory.cleanup.scans.get": route({
    method: "GET",
    path: "/api/memory/cleanup/scans/:id",
    summary: "A cleanup scan: running with its phase, finished with its findings, or failed with its code",
    tag: "memory",
    scope: "content",
    params: IdParams,
    responses: { 200: CleanupScanSchema },
    errors: [notFound("The scan")],
  }),
  "memory.cleanup.decisions": route({
    method: "PUT",
    path: "/api/memory/cleanup/decisions",
    summary:
      "Store the owner's answers to findings of a scan (keep, archive, merge, snooze, unsure), one per finding of the scope; all or none",
    tag: "memory",
    scope: "owner",
    body: CleanupDecisionsBody,
    responses: { 200: z.object({ saved: z.number().int().min(0) }) },
    errors: [notFound("The scan"), cleanupScanStale],
  }),
  "memory.cleanup.apply": route({
    method: "POST",
    path: "/api/memory/cleanup/apply",
    summary:
      "Apply the decisions on a finished scan: move what is under memory/ to memory/archive/AAAA-MM-DD-<id>/ with a manifest, and list what lies outside memory/ as proposals",
    tag: "memory",
    scope: "owner",
    body: z.object({ scanId: z.string().min(1).max(64) }),
    responses: {
      200: z.object({
        /** The manifest of the moves; null when nothing moved. */
        manifest: z.string().nullable(),
        moved: CleanupMovesSchema,
        skipped: CleanupSkippedSchema,
        /** The proposal list under artifacts/cleanup/; null when there is none. */
        proposals: z.string().nullable(),
      }),
    },
    errors: [
      notFound("The scan"),
      err(409, "scan_running", "The scan has not finished; the message names it"),
      cleanupScanStale,
      cleanupRestoreInProgress,
    ],
  }),
  "memory.cleanup.undo": route({
    method: "POST",
    path: "/api/memory/cleanup/undo",
    summary:
      "Move back what an apply archived, by its manifest: each file still as it was left and whose origin is free",
    tag: "memory",
    scope: "owner",
    body: z.object({
      manifest: z.string().min(1).max(4096).refine(isAbsolutePath, "manifest: an absolute path"),
    }),
    responses: { 200: z.object({ restored: CleanupMovesSchema, skipped: CleanupSkippedSchema }) },
    errors: [
      notFound("The manifest"),
      err(
        409,
        "undo_conflict",
        "The manifest is not one this version can undo (its v is not 1, or it names a path outside its archive)",
      ),
      cleanupRestoreInProgress,
    ],
  }),
  "memory.reviews.list": route({
    method: "GET",
    path: "/api/memory/reviews",
    summary:
      "The notes whose review fell due (kind=due, oldest first) or the notes of memory/notes/ with no nature (kind=unclassified), from the index rows only",
    tag: "memory",
    scope: "content",
    query: z.object({
      kind: z.enum(["due", "unclassified"]).optional(),
      context: ContextQuery,
      natureza: NaturezaQuery,
      escopo: EscopoQuery,
      limit: z.coerce.number().int().min(1).max(200).optional(),
    }),
    responses: {
      200: z.object({
        items: z.array(ReviewItemSchema),
        /** Everything that matches, beyond `limit`. */
        total: z.number().int().min(0),
        /** The next day something falls due, or null. */
        nextDue: DaySchema.nullable(),
      }),
    },
    errors: [contextNotFound],
  }),
  "memory.reviews.decide": route({
    method: "POST",
    path: "/api/memory/reviews",
    summary:
      "Decide a review: still holds, snooze, never again, changed my mind, became real, classify, or restore a stored decision; a note of memory/ is written through the guarded properties write, any other file only in the database",
    tag: "memory",
    scope: "owner",
    body: z.object({
      path: z.string().min(1).max(4096),
      action: z.enum(REVIEW_ACTIONS),
      /** `snooze`: 1 to 365 days. */
      days: z.number().int().min(1).max(365).optional(),
      /** `classify`: the nature the person chose. */
      natureza: z.enum(NATUREZA_VALUES).optional(),
      /** A write to a note of memory/: the version the caller read. */
      baseVersion: NoteVersionSchema.optional(),
      /** `became_fact`: the fact to assert, with the note as its source. */
      fact: z
        .object({
          subject: z.string().min(1).max(2000),
          predicate: z.string().min(1).max(2000),
          object: z.string().min(1).max(2000),
          validFrom: z.number().int().optional(),
        })
        .optional(),
      /** `restore`: the `previous` a decision answered (null removes the stored decisions). */
      state: ReviewStateSchema.nullable().optional(),
    }),
    responses: {
      200: z.object({
        path: z.string(),
        /** The file's stored decisions after this one, or null. */
        state: ReviewStateSchema.nullable(),
        /** The stored decisions before this one, or null: what `restore` takes to undo it. */
        previous: ReviewStateSchema.nullable(),
        /** The note's new version, when the note was written. */
        version: NoteVersionSchema.optional(),
        fact: FactSchema.optional(),
      }),
    },
    errors: [
      err(
        403,
        "note_not_editable",
        "became_fact, abandon and classify need a .md note of memory/ the engine does not generate (not ROUTER.md, areas/, journal/, contexts/)",
      ),
      err(403, "forbidden_path", "A link on the way or a private file would be written through"),
      notFound("An indexed file at the path, under today's policy,"),
      err(409, "edit_conflict", "The note changed after it was read; nothing was written"),
      err(
        409,
        "front_matter_unreadable",
        "The front matter is longer than 4 096 bytes or has no closing ---; nothing was written",
      ),
      err(413, "note_too_large", "The note is larger than the editing limit"),
    ],
  }),
  "memory.weeklyReview.list": route({
    method: "GET",
    path: "/api/memory/weekly-review",
    summary:
      "The weekly review (.specs/features/cerebro-rituais): the open loops of the journal window and MEMORY.md, the active projects with their next action and review day, someday, what ended and the inbox, from the index rows and the stored decisions",
    tag: "memory",
    scope: "owner",
    query: z.object({ context: ContextQuery }),
    responses: {
      200: z.object({
        /** The Monday of the current local week. */
        week: DaySchema,
        /** When this week's review was finished, or null. */
        finishedAt: z.number().int().nullable(),
        /** The week so far, or as stored when it was finished (G22). */
        counts: WeekCountsSchema,
        /** The epoch ms of the next weekly reminder, strictly after now (G23); null when it is off. */
        nextReminder: z.number().int().nullable(),
        loops: z.object({ items: z.array(LoopItemSchema), total: z.number().int().min(0) }),
        projects: z.object({ items: z.array(WeeklyProjectSchema), total: z.number().int().min(0) }),
        someday: z.object({ loops: z.array(LoopItemSchema), projects: z.array(WeeklyProjectSchema) }),
        archive: z.object({
          items: z.array(
            z.object({ path: z.string(), title: z.string(), editable: z.boolean(), doneSince: DaySchema }),
          ),
          total: z.number().int().min(0),
        }),
        inbox: z.object({
          items: z.array(z.object({ path: z.string(), title: z.string(), ageDays: z.number().int() })),
          total: z.number().int().min(0),
        }),
        /** How many notes the review queue of cerebro-natureza holds due today. */
        reviewsDue: z.number().int().min(0),
      }),
    },
  }),
  "memory.weeklyReview.loops": route({
    method: "POST",
    path: "/api/memory/weekly-review/loops",
    summary:
      "Decide an open loop (close, keep this week, someday, make it a project, make it a task of a project, or restore what a decision answered); only a project or a task writes a file",
    tag: "memory",
    scope: "owner",
    body: z.object({
      key: z.string().regex(/^[0-9a-f]{64}$/, "expected the 64 hex digits of a loop's key"),
      action: z.enum(LOOP_ACTIONS),
      /** `project`: the note's title, 1 to 120 characters (the loop's text cut at 120 without it). */
      name: z.string().max(2000).optional(),
      /** `task`: the `type: project` note of memory/ the line is added to. */
      project: z.string().min(1).max(4096).optional(),
      /** `task`: the version of that note the caller read. */
      baseVersion: NoteVersionSchema.optional(),
      /** `restore`: the `previous` a decision answered (null removes the stored decision). */
      previous: LoopDecisionSchema.nullable().optional(),
      /** `project`: the active work context, whose notes folder the note goes to (memory/notes/ without it). */
      context: ContextQuery,
    }),
    responses: {
      200: z.object({
        key: z.string(),
        /** The stored decision after this one, or null. */
        state: z.enum(LOOP_STATES).nullable(),
        /** The stored decision before this one, or null: what `restore` takes to undo it. */
        previous: LoopDecisionSchema.nullable(),
        /** `project` and `task`: the note made or written, with its new version. */
        created: z.object({ path: z.string(), version: NoteVersionSchema }).optional(),
      }),
    },
    errors: [
      err(
        403,
        "note_not_editable",
        "task: the project is not a .md note of memory/ the engine does not generate, or has no type: project",
      ),
      err(404, "loop_not_found", "The key is in neither list and has no stored decision; nothing was stored"),
      err(
        409,
        "edit_conflict",
        "task: the project note changed after it was read; nothing was written or stored",
      ),
    ],
  }),
  "memory.weeklyReview.archive": route({
    method: "POST",
    path: "/api/memory/weekly-review/archive",
    summary:
      "Archive what the week's list shows in archive or inbox (.specs/features/cerebro-rituais, door 5): the cleanup's move to memory/archive/AAAA-MM-DD-<id>/ with a manifest of scope weekly:<week>, and a proposal for what lies outside memory/",
    tag: "memory",
    scope: "owner",
    body: z.object({
      /** The Monday of the current local week. */
      week: DaySchema,
      /** 1 to 100 paths, each listed in archive or inbox of the list with no context. */
      paths: z.array(z.string().min(1).max(4096)).min(1).max(100),
    }),
    responses: {
      200: z.object({
        /** The manifest of the moves; null when nothing moved. */
        manifest: z.string().nullable(),
        moved: CleanupMovesSchema,
        skipped: CleanupSkippedSchema,
        /** The proposal list under artifacts/cleanup/; null when there is none. */
        proposals: z.string().nullable(),
      }),
    },
    errors: [weekMismatch, cleanupRestoreInProgress],
  }),
  "memory.weeklyReview.finish": route({
    method: "POST",
    path: "/api/memory/weekly-review/finish",
    summary:
      "Finish the week's review: store its counts and the time once, and add one line under ## Today of today's journal; again, it answers what was stored and writes nothing",
    tag: "memory",
    scope: "owner",
    body: z.object({
      /** The Monday of the current local week. */
      week: DaySchema,
    }),
    responses: {
      200: z.object({
        week: DaySchema,
        /** When the week was first finished. */
        finishedAt: z.number().int(),
        counts: WeekCountsSchema,
        /** The journal file and the bullet written to it (as written the first time). */
        journal: z.object({ path: z.string(), line: z.string() }),
      }),
    },
    errors: [
      weekMismatch,
      err(
        403,
        "forbidden_path",
        "Today's journal is reached through a link or is a private file; nothing was written",
      ),
      err(
        404,
        "not_a_file",
        "Today's journal names something that is not a regular file; nothing was written",
      ),
      err(413, "file_too_large", "Today's journal is larger than what is read of it; nothing was written"),
    ],
  }),
  "memory.tasks.add": route({
    method: "POST",
    path: "/api/memory/tasks",
    summary:
      "Add `- [ ] <text>` as the last line of a note under memory/ (.specs/features/cerebro-rituais, door 3), only if the note is still the version the caller read",
    tag: "memory",
    scope: "owner",
    body: z.object({
      path: z.string().min(1).max(4096),
      /** 1 to 300 characters, with no line break. */
      text: z.string().max(2000),
      baseVersion: NoteVersionSchema,
    }),
    responses: { 200: TaskWrittenSchema },
    errors: [
      err(403, "forbidden_path", "A link on the way or a private file would be written through"),
      err(
        403,
        "note_not_editable",
        "Not a .md file under memory/, or a file the engine generates (ROUTER.md, areas/, journal/, contexts/)",
      ),
      err(404, "note_missing", "The note does not exist"),
      err(409, "edit_conflict", "The file changed after it was read; nothing was written"),
      err(413, "note_too_large", "The note is larger than the editing limit"),
    ],
  }),
  "memory.mentions.list": route({
    method: "GET",
    path: "/api/memory/mentions",
    summary:
      "The unlinked mentions of an indexed note (.specs/features/cerebro-rituais, door 6): the lines of other notes that name it by its title, its file name or an alias, as a whole word outside code and links, from notes that do not link to it",
    tag: "memory",
    scope: "content",
    query: z.object({
      id: z.coerce.number().int(),
      /** Only sources inside this work context (`400 validation` for an id that names none). */
      context: ContextQuery,
      /** 1 to 50, 20 without it. */
      limit: z.coerce.number().int().min(1).max(50).optional(),
    }),
    responses: {
      200: z.object({
        /** The note the mentions name. */
        file: FileRowSchema,
        /** Its terms: the title, the file name, the aliases, each of 4 characters or more, one per fold. */
        terms: z.array(z.string()),
        items: z.array(
          z.object({
            file: FileRowSchema,
            line: z.number().int().min(1),
            /** At most 160 characters of the line, around the term as written. */
            excerpt: z.string(),
            /** The entry of `terms` the line holds. */
            term: z.string(),
            editable: z.boolean(),
            /** The source's version when it was read, for "Linkar"; null when it is not editable. */
            version: NoteVersionSchema.nullable(),
          }),
        ),
        /** Every mention, beyond the `limit` answered. */
        total: z.number().int().min(0),
      }),
    },
    errors: [notFound("The file")],
  }),
  "memory.mentions.link": route({
    method: "POST",
    path: "/api/memory/mentions/link",
    summary:
      "Turn the first match of a term on one line of a note into a wikilink to the target (.specs/features/cerebro-rituais, door 7), only if the note is still the version the caller read",
    tag: "memory",
    scope: "owner",
    body: z.object({
      /** The note under memory/ that names the target. */
      source: z.string().min(1).max(4096),
      /** 1-based. */
      line: z.number().int().min(1),
      term: z.string().min(1).max(2000),
      /** The id of the indexed file the link leads to. */
      target: z.number().int(),
      baseVersion: NoteVersionSchema,
    }),
    responses: {
      200: z.object({
        path: z.string(),
        version: NoteVersionSchema,
        /** The wikilink written. */
        link: z.string(),
      }),
    },
    errors: [
      err(
        403,
        "note_not_editable",
        "Not a .md file under memory/, a file the engine generates (ROUTER.md, areas/, journal/, contexts/), or one reached through a link",
      ),
      err(404, "note_missing", "The note does not exist"),
      err(404, "not_found", "The target is no indexed file"),
      err(409, "edit_conflict", "The file changed after it was read; nothing was written"),
      err(
        409,
        "mention_gone",
        "The line no longer holds the term outside code and links; nothing was written",
      ),
      err(413, "note_too_large", "The note is larger than the editing limit"),
    ],
  }),
  "memory.routers": route({
    method: "POST",
    path: "/api/memory/routers",
    summary: "Regenerate the router files of the second brain",
    tag: "memory",
    scope: "owner",
    responses: { 200: z.object({ written: z.array(z.string()) }) },
  }),
  "memory.routers.check": route({
    method: "GET",
    path: "/api/memory/routers/check",
    summary: "Problems found in the router files (missing master, dangling links, staleness)",
    tag: "memory",
    scope: "content",
    responses: { 200: z.array(z.object({ file: z.string(), problem: z.string() })) },
  }),
  "memory.recall": route({
    method: "GET",
    path: "/api/memory/recall",
    summary: `Layered recall: keywords, index, top files, sections, pointers. ${memoryScopeNote}; ${contextNote}`,
    tag: "memory",
    scope: "content",
    query: z.object({
      q: z.string().min(1).max(2000),
      k: z.coerce.number().int().min(1).max(10).optional(),
      area: z.string().optional(),
      excerptChars: z.coerce.number().int().min(200).max(20_000).optional(),
      /** Skip the frequency bookkeeping (dry runs, UI previews). */
      record: QueryFlag,
      context: ContextQuery,
      /** Only excerpts of these natures (one with none is not returned) / of files of these scopes (AC 12). */
      natureza: NaturezaQuery,
      escopo: EscopoQuery,
      /** `false` (or `0`): the reranker is not called for this recall; `true` cannot turn on a disabled one (door 5). */
      rerank: QueryFlag,
    }),
    responses: { 200: RecallResultSchema },
    errors: [contextNotFound],
  }),
  "memory.recall.stats": route({
    method: "GET",
    path: "/api/memory/recall/stats",
    summary: "How often each path was recalled",
    tag: "memory",
    scope: "content",
    query: z.object({ limit: z.coerce.number().int().min(1).max(500).optional() }),
    responses: { 200: RecallStatsSchema },
  }),
  // cerebro-perguntar, door 1: an ask is a run of the read-only skill brain-ask, judged on read (door 3)
  "memory.ask": route({
    method: "POST",
    path: "/api/memory/ask",
    summary:
      "Ask the second brain: the recall of the scope as agents read it abstains (200, no run) or starts the brain-ask skill (202)",
    tag: "memory",
    scope: "owner",
    body: askBody,
    responses: {
      200: z.object({
        status: z.literal("abstained"),
        abstainReason: z.enum(["no_match", "weak"]),
        consulted: z.number().int().min(0),
      }),
      202: z.object({ status: z.literal("running"), id: z.string() }),
    },
    errors: [
      contextNotFound,
      err(
        400,
        "folder_outside_index",
        "The folder of the scope is not inside memory/ nor an indexed folder, or is in a folder hidden from agents",
      ),
      err(400, "unknown_note", "A path of the notes scope is no index row agents may read"),
      err(409, "ask_in_progress", "A brain-ask run is queued, running or waiting for approval"),
      err(409, "skill_unavailable", "The brain-ask skill is missing, disabled or not a memory skill"),
      err(409, "budget_exhausted", "The skill's daily budget is exhausted"),
    ],
  }),
  "memory.ask.list": route({
    method: "GET",
    path: "/api/memory/ask",
    summary: "The recent asks, newest first: the runs of brain-ask, each with its status as judged today",
    tag: "memory",
    scope: "owner",
    query: z.object({ limit: z.coerce.number().int().min(1).max(100).optional() }),
    responses: { 200: z.object({ items: z.array(AskListItemSchema) }) },
  }),
  "memory.ask.get": route({
    method: "GET",
    path: "/api/memory/ask/:id",
    summary:
      "An ask and, once its run is done, its answer checked by today's policy, folders and scope (answered or refused)",
    tag: "memory",
    scope: "owner",
    params: IdParams,
    responses: { 200: AskDetailSchema },
    errors: [notFound("A run of brain-ask with this id")],
  }),
  // cerebro-entidades-resumos, doors 2 to 4: the entities the notes name, read by audience, and the owner's corrections
  "memory.entities.list": route({
    method: "GET",
    path: "/api/memory/entities",
    summary:
      "The entities the notes name (people, projects, tags, terms), as the caller's audience sees them: by files, then name",
    tag: "memory",
    scope: "content",
    query: z.object({
      kind: z.enum(ENTITY_KIND_VALUES).optional(),
      /** A word prefix of the normalized name. */
      q: z.string().min(1).max(200).optional(),
      /** Only the mentions of files of this work context are counted. */
      context: ContextQuery,
      /** Only the mentions of this file of the index are counted (the note panel's fold, Landing 8a). */
      file: z.coerce.number().int().min(1).optional(),
      limit: z.coerce.number().int().min(1).max(200).optional(),
      offset: z.coerce.number().int().min(0).max(100_000).optional(),
    }),
    responses: {
      200: z.object({
        items: z.array(EntityItemSchema),
        /** Every entity that matches, before `limit` and `offset`. */
        total: z.number().int().min(0),
      }),
    },
    errors: [contextNotFound, entitiesDisabled],
  }),
  "memory.entities.get": route({
    method: "GET",
    path: "/api/memory/entities/:key",
    summary:
      "One entity as the caller's audience sees it: its home note, its mentions with an excerpt, the entities it shares files with, the names that may be the same and the owner's corrections that touch it",
    tag: "memory",
    scope: "content",
    params: z.object({
      /** `<kind>:<normalized name>`: one of the four kinds, then letters, digits and single spaces. */
      key: z
        .string()
        .max(300)
        .regex(
          /^(?:perfil|projeto|tag|termo):[\p{L}\p{N}]+(?: [\p{L}\p{N}]+)*$/u,
          "expected <kind>:<normalized name>",
        ),
    }),
    query: z.object({ context: ContextQuery }),
    responses: { 200: EntityDetailSchema },
    errors: [notFound("An entity with this key the caller sees"), contextNotFound, entitiesDisabled],
  }),
  "memory.entities.corrections": route({
    method: "POST",
    path: "/api/memory/entities/corrections",
    summary:
      "The owner's correction of the entities (merge, separate, ignore, rename, undo; accept and reject a suggestion), kept by normalized names and applied on every read",
    tag: "memory",
    scope: "owner",
    body: z.object({
      action: z.enum(ENTITY_CORRECTION_ACTIONS),
      key: z.string().min(1).max(300).optional(),
      other: z.string().min(1).max(300).optional(),
      name: z.string().min(1).max(80).optional(),
      id: z.number().int().min(1).optional(),
      suggestion: z.string().min(1).max(100).optional(),
    }),
    responses: {
      200: z.object({
        correction: EntityCorrectionSchema.pick({ id: true, action: true, names: true, createdAt: true }),
        /** The entity the correction leaves `key` in, when it is still listed. */
        entity: EntityItemSchema.optional(),
      }),
    },
    errors: [
      notFound("An entity key or other the owner sees, a correction id or a suggestion"),
      err(
        409,
        "correction_conflict",
        "The pair has an active opposite correction, or the correction was undone already",
      ),
      err(409, "too_many_corrections", "2 000 corrections are active"),
      entitiesDisabled,
    ],
  }),
  // cerebro-entidades-resumos, door 6: a summary of an area or a context is a run of the read-only skill brain-summarize,
  // judged on read, and old when its sources changed
  "memory.summaries.list": route({
    method: "GET",
    path: "/api/memory/summaries",
    summary:
      "The summaries of every area of settings.areas, then every work context, each with its state as the caller sees it",
    tag: "memory",
    scope: "content",
    responses: { 200: z.object({ items: z.array(SummaryListItemSchema) }) },
  }),
  "memory.summaries.get": route({
    method: "GET",
    path: "/api/memory/summaries/:kind/:id",
    summary:
      "The summary of an area or a context: the newest run whose summary.json passes today, its paragraphs and sources as the caller sees them, fresh or stale",
    tag: "memory",
    scope: "content",
    params: SummaryScopeInSchema,
    responses: { 200: SummaryDetailSchema },
    errors: [scopeNotFound],
  }),
  "memory.summaries.start": route({
    method: "POST",
    path: "/api/memory/summaries",
    summary:
      "Summarize an area or a context: up to 30 sources the agents read, recorded with their size, mtime and SHA-256, handed to the brain-summarize skill (202)",
    tag: "memory",
    scope: "owner",
    body: z.object({ scope: SummaryScopeInSchema }),
    responses: { 202: z.object({ id: z.string(), status: z.literal("running") }) },
    errors: [
      scopeNotFound,
      err(409, "empty_scope", "The scope has no file the agents read"),
      err(
        409,
        "summary_in_progress",
        "A brain-summarize run of this scope is queued, running or waiting for approval",
      ),
      err(409, "skill_unavailable", "The brain-summarize skill is missing, disabled or not a memory skill"),
      err(409, "budget_exhausted", "The skill's daily budget is exhausted"),
    ],
  }),
  // cerebro-entidades-resumos, door 9: the AI suggestions of entities, a run of the read-only skill brain-entities over up
  // to 20 notes that changed, judged on read and worth nothing until the owner accepts one (door 10)
  "memory.entities.suggestions.list": route({
    method: "GET",
    path: "/api/memory/entities/suggestions",
    summary:
      "The AI suggestions of entities of the newest finished batch that pass today's check and are still pending, the newest batch, and when the next automatic one may start",
    tag: "memory",
    scope: "owner",
    responses: {
      200: z.object({
        items: z.array(SuggestionItemSchema),
        lastBatch: SuggestionBatchSchema.optional(),
        /** With memory.entities.llm.enabled on: from when the service may start a batch on its own. */
        nextBatchAt: z.number().optional(),
      }),
    },
  }),
  "memory.entities.suggestions.start": route({
    method: "POST",
    path: "/api/memory/entities/suggestions",
    summary:
      "Ask for AI suggestions of entities now: a run of the brain-entities skill over up to 20 Markdown notes the agents read that changed since the last batch (202)",
    tag: "memory",
    scope: "owner",
    responses: { 202: z.object({ id: z.string(), status: z.literal("running") }) },
    errors: [
      err(409, "nothing_to_read", "No note the agents read changed since the last batch"),
      err(
        409,
        "suggestions_in_progress",
        "A batch of brain-entities is queued, running or waiting for approval",
      ),
      err(409, "skill_unavailable", "The brain-entities skill is missing, disabled or not a memory skill"),
      err(409, "budget_exhausted", "The skill's daily budget is exhausted"),
      entitiesDisabled,
    ],
  }),
  "memory.journal": route({
    method: "GET",
    path: "/api/memory/journal",
    summary: "A day's journal (created from the template on first access), or the last N days with days=",
    tag: "memory",
    scope: "content",
    query: z.object({
      date: journalDate.optional(),
      days: z.coerce.number().int().min(1).max(90).optional(),
    }),
    responses: {
      200: z.union([
        JournalDaySchema.extend({ sections: JournalSectionsSchema, dates: z.array(z.string()) }),
        z.object({
          today: z.string(),
          days: z.array(JournalDaySchema.extend({ sections: JournalSectionsSchema })),
        }),
      ]),
    },
    // cerebro-memoria-confiavel, G15: one day the caller may not see (`journal/` hidden from it) is not there, and is
    // not made.
    errors: [notFound("For a paired device or a run: a day in a folder hidden from it")],
  }),
  "memory.journal.append": route({
    method: "POST",
    path: "/api/memory/journal/append",
    summary: "Add a line under a section of a day's journal",
    tag: "memory",
    scope: "owner",
    body: z.object({
      text: z.string().min(1).max(4000),
      section: z.enum(JOURNAL_SECTION_NAMES).optional(),
      date: journalDate.optional(),
      timestamp: z.boolean().optional(),
      /**
       * `agent`: an agent wrote the line through the owner's token (the MCP tool); it ends with ` (autor:: agente)`, as
       * every line a run's credential appends does (.specs/features/cerebro-memoria-confiavel, door 9).
       */
      author: z.enum(["agent"]).optional(),
    }),
    responses: { 200: JournalDaySchema.extend({ sections: JournalSectionsSchema }) },
    // cerebro-memoria-confiavel, door 12: a run's credential writes the journal only where agents may write.
    errors: [
      err(403, "folder_hidden", "A run's credential or mordomo mcp: the journal is hidden from agents"),
      err(403, "folder_read_only", "A run's credential or mordomo mcp: agents may only read the journal"),
    ],
  }),
  "memory.hygiene": route({
    method: "GET",
    path: "/api/memory/hygiene",
    summary: "Orphans, dangling links, stale files, skills never run, silent routines and unused connectors",
    tag: "memory",
    scope: "content",
    query: z.object({
      staleDays: z.coerce.number().int().min(1).max(3650).optional(),
      silentRoutineDays: z.coerce.number().int().min(1).max(3650).optional(),
      unusedConnectorDays: z.coerce.number().int().min(1).max(3650).optional(),
      perKind: z.coerce.number().int().min(1).max(500).optional(),
    }),
    responses: { 200: HygieneReportSchema },
  }),
  "memory.facts.list": route({
    method: "GET",
    path: "/api/memory/facts",
    summary:
      "Bi-temporal facts: currently valid by default, asOf for a point in time of the world, knownAt for a point in time of the record, includeExpired and includeRetracted for history",
    tag: "memory",
    scope: "content",
    query: z.object({
      subject: z.string().max(2000).optional(),
      predicate: z.string().max(2000).optional(),
      asOf: z.coerce.number().int().optional(),
      knownAt: z.coerce.number().int().optional(),
      includeExpired: QueryFlag,
      includeRetracted: QueryFlag,
      limit: z.coerce.number().int().min(1).max(2000).optional(),
    }),
    responses: {
      200: z.object({
        facts: z.array(FactSchema),
        stats: z.object({ open: z.number(), expired: z.number(), subjects: z.number() }),
      }),
    },
  }),
  "memory.facts.assert": route({
    method: "POST",
    path: "/api/memory/facts",
    summary:
      "Assert a fact (201 when new, 200 when an identical open fact already existed); a run's credential stores a proposal instead (202)",
    tag: "memory",
    scope: "owner",
    body: z
      .object({
        subject: z.string().min(1).max(2000),
        predicate: z.string().min(1).max(2000),
        object: z.string().min(1).max(2000),
        validFrom: z.number().int().optional(),
        /** The end of the interval in the world (cerebro-memoria-confiavel, door 2): after `validFrom`. */
        validTo: z.number().int().optional(),
        sourceRunId: z.string().max(200).nullable().optional(),
        sourcePath: z.string().max(4096).nullable().optional(),
        /** A line of `sourcePath`, from 1 (door 3). */
        sourceLine: z.number().int().optional(),
      })
      .superRefine((b, ctx) => {
        if (b.validTo !== undefined && b.validFrom !== undefined && b.validTo <= b.validFrom) {
          ctx.addIssue({ code: "custom", path: ["validTo"], message: "validTo: must be after validFrom" });
        }
        if (b.sourceLine !== undefined && (b.sourceLine < 1 || !b.sourcePath)) {
          ctx.addIssue({
            code: "custom",
            path: ["sourceLine"],
            message: "sourceLine: a line of sourcePath, from 1",
          });
        }
      }),
    responses: {
      200: z.object({ fact: FactSchema, invalidated: z.array(FactSchema), unchanged: z.boolean() }),
      201: z.object({ fact: FactSchema, invalidated: z.array(FactSchema), unchanged: z.boolean() }),
      /** A run's credential: the fact waits in the review inbox (cerebro-memoria-confiavel, door 9). */
      202: z.object({ proposal: ProposalSchema }),
    },
    errors: [
      err(
        400,
        "provenance_required",
        "The fact names no source, no run and no proposal, and the owner did not write it",
      ),
      err(
        409,
        "fact_overlap",
        "A fact of the same subject and predicate holds over the whole new interval; nothing was written",
      ),
      err(429, "too_many_proposals", "200 proposals already wait for review; nothing was stored"),
    ],
  }),
  "memory.facts.retract": route({
    method: "POST",
    path: "/api/memory/facts/:id/retract",
    summary:
      "Close a fact at this instant (reason ended, the default), or record that it was never true (reason wrong)",
    tag: "memory",
    scope: "owner",
    params: z.object({ id: z.coerce.number().int().positive() }),
    body: z.object({ reason: z.enum(["ended", "wrong"]).optional() }),
    bodyOptional: true,
    responses: { 200: FactSchema },
    errors: [notFound("The fact")],
  }),
  "memory.history.list": route({
    method: "GET",
    path: "/api/memory/history",
    summary:
      "The versions of a file of memory/ (path, relative to memory/), or the newest 100 changes across memory/, newest first (.specs/features/cerebro-memoria-confiavel, door 4)",
    tag: "memory",
    scope: "content",
    query: z.object({
      path: MemoryRelPath.optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
    }),
    responses: { 200: z.object({ versions: z.array(MemoryVersionSchema) }) },
  }),
  "memory.history.get": route({
    method: "GET",
    path: "/api/memory/history/:id",
    summary:
      "One version: its text, the unified diff from the current file (or from nothing) to it, and the current file's version",
    tag: "memory",
    scope: "content",
    params: z.object({ id: z.coerce.number().int().positive() }),
    responses: {
      200: z.object({
        id: z.number(),
        path: z.string(),
        at: z.number(),
        author: z.string(),
        origin: z.enum(VERSION_ORIGIN_VALUES),
        content: z.string(),
        diff: z.string(),
        /** The version of the file as it is now, or null when there is no file. */
        current: NoteVersionSchema.nullable(),
      }),
    },
    errors: [
      err(403, "forbidden_path", "The current file is reached through a link or is a private file"),
      err(404, "not_a_file", "The path of the version names something that is not a regular file now"),
      notFound("The version (a removed version holds no bytes)"),
    ],
  }),
  "memory.history.restore": route({
    method: "POST",
    path: "/api/memory/history/restore",
    summary:
      "Put a version's bytes back: over the file when it exists (baseVersion is its version), or as a new file when it does not (no baseVersion)",
    tag: "memory",
    scope: "owner",
    body: z.object({ id: z.number().int().positive(), baseVersion: NoteVersionSchema.optional() }),
    responses: { 200: z.object({ path: z.string(), version: NoteVersionSchema }) },
    errors: [
      err(403, "forbidden_path", "A link on the way or a private file would be written through"),
      err(
        403,
        "note_not_editable",
        "Not a .md file under memory/, or a file the engine generates (ROUTER.md, areas/, journal/, contexts/)",
      ),
      err(404, "not_a_file", "The path of the version names something that is not a regular file now"),
      notFound("The version (a removed version holds no bytes)"),
      err(409, "edit_conflict", "The file is not the version named, or it exists again; nothing was written"),
    ],
  }),
  "memory.proposals.list": route({
    method: "GET",
    path: "/api/memory/proposals",
    summary:
      "What agents proposed to write to the memory, newest first: pending, or decided (accepted, partial, rejected, superseded) (.specs/features/cerebro-memoria-confiavel, door 5)",
    tag: "memory",
    scope: "content",
    query: z.object({
      status: z.enum(["pending", "decided"]).optional(),
      limit: z.coerce.number().int().min(1).max(200).optional(),
    }),
    responses: { 200: z.object({ items: z.array(ProposalSummarySchema), total: z.number() }) },
  }),
  "memory.proposals.get": route({
    method: "GET",
    path: "/api/memory/proposals/:id",
    summary:
      "One proposal: its operations with their trust and state, and the unified diff from the current file to what accepting it writes, with the version of the file it read",
    tag: "memory",
    scope: "content",
    params: z.object({ id: z.string().regex(/^mp_[0-9a-f]{16}$/, "expected mp_ and 16 hex digits") }),
    responses: {
      200: ProposalSchema.extend({
        ops: z.array(ProposalOpViewSchema),
        /** What accepting each fact of the proposal does to the facts that exist (empty for the other kinds). */
        effects: z.array(FactEffectSchema),
        diff: z.string(),
        /** The version of the file the diff starts from (MEMORY.md, or the note), or null when there is none. */
        baseVersion: NoteVersionSchema.nullable(),
      }),
    },
    errors: [
      err(403, "forbidden_path", "MEMORY.md or the note is reached through a link or is a private file"),
      err(404, "not_a_file", "MEMORY.md or the note names something that is not a regular file now"),
      err(413, "file_too_large", "MEMORY.md or the note is larger than what is read of it"),
      notFound("The proposal"),
    ],
  }),
  "memory.proposals.create": route({
    method: "POST",
    path: "/api/memory/proposals",
    summary:
      "Propose a fact, a new note or a note's new text for the owner to review (what the MCP tools send); nothing is written until it is accepted",
    tag: "memory",
    scope: "owner",
    body: ProposalBodySchema,
    responses: { 201: z.object({ proposal: ProposalSchema }) },
    errors: [err(429, "too_many_proposals", "200 proposals already wait for review; nothing was stored")],
  }),
  "memory.proposals.decide": route({
    method: "POST",
    path: "/api/memory/proposals/:id/decide",
    summary:
      "Accept a proposal (all its valid operations, or the ones named) or reject it; accepting writes through the guarded writer, records the versions and asserts the facts, or nothing",
    tag: "memory",
    scope: "owner",
    params: z.object({ id: z.string().regex(/^mp_[0-9a-f]{16}$/, "expected mp_ and 16 hex digits") }),
    body: z.object({
      action: z.enum(["accept", "reject"]),
      /** The indexes of the operations to apply (accept); absent: every valid one. */
      ops: z.array(z.number().int().min(0)).min(1).max(PROPOSAL_MAX_OPS).optional(),
      /** The version of MEMORY.md the owner saw (`GET /api/memory/proposals/:id`); absent when it did not exist. */
      baseVersion: NoteVersionSchema.optional(),
    }),
    responses: {
      200: z.object({
        proposal: ProposalSchema,
        /** The files written, relative to memory/, with their new version. */
        written: z.array(z.object({ path: z.string(), version: NoteVersionSchema })),
        facts: z.array(FactSchema),
      }),
    },
    errors: [
      err(403, "forbidden_path", "A link on the way or a private file would be read or written through"),
      err(404, "not_a_file", "MEMORY.md, a topic or the note names something that is not a regular file now"),
      err(413, "file_too_large", "MEMORY.md or a topic is larger than what is read of it"),
      notFound("The proposal"),
      err(
        409,
        "edit_conflict",
        "The file is not the version named, or changed while it was written; nothing was written",
      ),
      err(409, "proposal_decided", "The proposal was already decided"),
      err(
        409,
        "memory_over_budget",
        "With these operations MEMORY.md would pass 200 lines or 25 000 bytes and would not be smaller than now",
      ),
      err(413, "note_too_large", "The note is larger than the editing limit"),
      // what accepting a note or a fact answers, as the owner's own route would
      err(400, "unknown_area", "A note_create names an area that is not one of the areas in the settings"),
      err(403, "note_not_editable", "A note_save names a file that is not an editable note of memory/"),
      err(404, "note_missing", "A note_save names a note that does not exist any more; it is not created"),
      err(409, "note_exists", "Ninety-nine notes already have the name a note_create would take"),
      err(409, "structure_fixed", "memory.notes.fixedStructure is on and a note_create would make a folder"),
      err(
        409,
        "fact_overlap",
        "A fact of the same subject and predicate holds over the whole interval of a fact",
      ),
    ],
  }),
  "memory.export": route({
    method: "POST",
    path: "/api/memory/export",
    summary:
      "Copy a folder the owner reads (under memory/ or an indexed folder) to artifacts/exports/<name>-YYYY-MM-DD-HHMM/ with mordomo-export.json, the path, sha256 and size of each file (.specs/features/cerebro-memoria-confiavel, door 14)",
    tag: "memory",
    scope: "owner",
    body: z.object({ folder: z.string().min(1).max(4096).refine(isAbsolutePath, "an absolute path") }),
    responses: { 200: z.object({ path: z.string(), files: z.number(), bytes: z.number() }) },
    errors: [
      err(
        403,
        "forbidden_path",
        "The folder is outside what the owner reads, or holds the home's config/ or logs/",
      ),
      notFound("The folder"),
      err(409, "exists", "The 99 export folders of this name and minute are taken; nothing was copied"),
      err(
        413,
        "folder_too_large",
        "More than 2 000 files, 500 folders, 64 MiB, 12 levels, or a file of 8 MiB; nothing is left",
      ),
    ],
  }),
  "memory.import": route({
    method: "POST",
    path: "/api/memory/import",
    summary:
      "Copy a folder the owner reads, outside memory/, into a new memory/notes/<folder>/, each copied note with an import version (door 15)",
    tag: "memory",
    scope: "owner",
    body: z.object({
      sourceDir: z.string().min(1).max(4096).refine(isAbsolutePath, "an absolute path"),
      /** The new folder's name, by the slug rule; absent: the source's own name. */
      folder: z.string().min(1).max(200).optional(),
    }),
    responses: {
      200: z.object({
        folder: z.string(),
        files: z.number(),
        bytes: z.number(),
        /** What was left out, relative to the source: links, secret files, what the filter refuses. */
        skipped: z.array(z.string()),
      }),
    },
    errors: [
      err(
        403,
        "forbidden_path",
        "The source is outside what the owner reads, or holds the home's config/ or logs/",
      ),
      notFound("The source folder"),
      err(409, "exists", "memory/notes/<folder>/ already exists; nothing was copied"),
      err(
        413,
        "folder_too_large",
        "More than 2 000 files, 500 folders, 64 MiB, 12 levels, or a file of 8 MiB; nothing is left",
      ),
    ],
  }),
  "memory.query": route({
    method: "GET",
    path: "/api/memory/query",
    summary: "Dataview-style query over inline `key:: value` fields: where=key, key:value or key:~substring",
    tag: "memory",
    scope: "content",
    query: z.object({
      where: z.string().min(1).max(500),
      limit: z.coerce.number().int().min(1).max(1000).optional(),
    }),
    responses: { 200: z.object({ where: z.string(), files: z.array(FileRowSchema) }) },
  }),
} as const;
