/**
 * The schema of a partial update: every key optional, and a key that was not sent stays absent.
 *
 * `.partial()` alone does not do that: an optional field over a `.default()` is filled in by the parse, so a patch
 * would carry the default of every key its writer did not send and overwrite what is stored.
 */
import type { z } from "zod";

function withoutDefault(schema: z.ZodType): z.ZodType {
  const def = schema._zod.def as unknown as { type: string; innerType?: z.ZodType };
  if (def.type === "default" || def.type === "prefault") return withoutDefault(def.innerType!);
  if (def.type === "catch")
    return schema.clone({ ...def, innerType: withoutDefault(def.innerType!) } as never);
  return schema;
}

export function patchOf<S extends z.ZodRawShape>(
  object: z.ZodObject<S>,
): z.ZodObject<{ [K in keyof S]: z.ZodOptional<S[K]> }> {
  const shape = Object.fromEntries(
    Object.entries(object.shape).map(([key, value]) => [key, withoutDefault(value as z.ZodType)]),
  );
  return object.clone({ ...object._zod.def, shape } as never).partial() as unknown as z.ZodObject<{
    [K in keyof S]: z.ZodOptional<S[K]>;
  }>;
}
