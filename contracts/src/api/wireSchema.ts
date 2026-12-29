/**
 * The schema of what is on the wire: the OUTPUT type of a schema, with nothing left to fill in.
 *
 * A route's schema describes what a handler returns. Zod parses INPUT: a key with `.default()` or `.catch()`, or a
 * value behind `preprocess`/`transform`, may be absent or odd and the parse repairs it, which is right for a request and
 * wrong for a response: the server always sends the key, and a client that reads the document must see it as required.
 * `wireSchema` rebuilds a schema so that
 *  - a `.default(x)` or `.catch(x)` is its inner type: the key is required, there is nothing to fill in;
 *  - a `preprocess` or a `transform` is its inner schema (what the server hands over is already the normalised value);
 *  - a refinement stays (it checks a value, it does not make one);
 *  - everything else keeps its shape, with the same rule applied underneath.
 * The same schema is the one the response check parses with and the one the document is generated from, so the two
 * cannot disagree about which keys are mandatory. It is memoised: the same schema gives the same result, so a named
 * schema used in several places is one object (the document points at it).
 *
 * A node whose children it does not know how to rebuild is an error, not a pass-through: a schema left as it was would
 * keep a `.default()` underneath that the rest of the contract believes is gone. The nodes no schema of the
 * contract uses (`readonly`, a promise, an object with a `catchall`) are in that case on purpose: they stop
 * the build with the type's name, so a schema that starts using one is a rebuild to write and a test for it, not a
 * rule that silently goes wrong.
 */
import { z } from "zod";

const memo = new WeakMap<z.ZodType, z.ZodType>();

type Def = Record<string, unknown> & { type: string };

export const defOf = (schema: z.ZodType): Def => schema._zod.def as unknown as Def;

/** The description and other metadata live in a registry, keyed by instance: a rebuilt schema takes its source's. */
function keepMeta(from: z.ZodType, to: z.ZodType): z.ZodType {
  const meta = z.globalRegistry.get(from);
  if (meta) z.globalRegistry.add(to, meta);
  return to;
}

/** `schema` with `def` instead of its own definition (same class, same methods, same checks). */
function rebuild(schema: z.ZodType, def: Def): z.ZodType {
  return keepMeta(schema, schema.clone(def as never));
}

/**
 * `inner`, carrying what was said on the wrapper taken off it: its refinements, and its description when `inner` has
 * none of its own.
 */
function unwrapped(schema: z.ZodType, bare: z.ZodType): z.ZodType {
  const checks = defOf(schema).checks as Parameters<z.ZodType["check"]> | undefined;
  const inner = checks?.length ? keepMeta(bare, bare.check(...checks)) : bare;
  return schema.description && !inner.description ? inner.describe(schema.description) : inner;
}

function build(schema: z.ZodType): z.ZodType {
  const def = defOf(schema);
  const wire = wireSchema;
  const child = (key: string): z.ZodType => wire(def[key] as z.ZodType);
  switch (def.type) {
    case "default":
    case "prefault":
    case "catch":
      return unwrapped(schema, child("innerType"));
    case "pipe": {
      // `a.pipe(b)` and `preprocess(f, b)` send `b`'s output; `a.transform(f)` sends what `a` describes, normalised.
      const out = def.out as z.ZodType;
      return unwrapped(schema, defOf(out).type === "transform" ? child("in") : wire(out));
    }
    case "object": {
      const shape = def.shape as Record<string, z.ZodType>;
      const mapped = Object.fromEntries(Object.entries(shape).map(([key, value]) => [key, wire(value)]));
      // `never` (strict) and `unknown` (passthrough) say what happens to other keys; any other catch-all is a schema,
      // which this does not rebuild: no schema of the contract has one.
      const catchall = def.catchall as z.ZodType | undefined;
      if (catchall && !["never", "unknown"].includes(defOf(catchall).type))
        throw new Error("wireSchema: an object with a catchall schema has no output-type rebuild");
      return rebuild(schema, { ...def, shape: mapped });
    }
    case "array":
      return rebuild(schema, { ...def, element: child("element") });
    case "optional":
    case "nullable":
      return rebuild(schema, { ...def, innerType: child("innerType") });
    case "record":
    case "map":
      return rebuild(schema, { ...def, valueType: child("valueType") });
    case "set":
      return rebuild(schema, { ...def, valueType: child("valueType") });
    case "union":
      return rebuild(schema, { ...def, options: (def.options as z.ZodType[]).map(wire) });
    case "intersection":
      return rebuild(schema, { ...def, left: child("left"), right: child("right") });
    case "tuple":
      return rebuild(schema, {
        ...def,
        items: (def.items as z.ZodType[]).map(wire),
        ...(def.rest ? { rest: child("rest") } : {}),
      });
    case "lazy": {
      const getter = def.getter as () => z.ZodType;
      // zod caches what the getter returned on the definition, and the copy must not inherit it
      return rebuild(schema, { ...def, _cachedInner: undefined, getter: () => wire(getter()) });
    }
    default:
      if (LEAVES.has(def.type)) return schema;
      throw new Error(
        `wireSchema: ${def.type} has no output-type rebuild, so the contract cannot say what it sends`,
      );
  }
}

/** The zod types with nothing underneath: they are their own output type. */
const LEAVES: ReadonlySet<string> = new Set([
  "string",
  "number",
  "int",
  "nan",
  "bigint",
  "boolean",
  "date",
  "symbol",
  "undefined",
  "null",
  "any",
  "unknown",
  "never",
  "void",
  "literal",
  "enum",
  "custom",
]);

/** The schema of the output type of `schema`: what a response carries, with nothing left to fill in. */
export function wireSchema(schema: z.ZodType): z.ZodType {
  const hit = memo.get(schema);
  if (hit) return hit;
  const built = build(schema);
  memo.set(schema, built);
  return built;
}
