import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  API,
  NAMED_SCHEMAS,
  QUERY_FLAG_TEXTS,
  QueryFlag,
  declaredErrors,
  isRawResponse,
  wireSchema,
  type ErrorDoc,
  type RouteDefinition,
} from "@mordomo/contracts";
import { bind } from "./contract.js";
import { API_VERSION } from "./apiVersion.js";

/**
 * `GET /api/v1/openapi.json`: the OpenAPI 3.1 description of the API, generated from the route table (`API`,
 * `@mordomo/contracts`). Each operation carries its parameters, its request body, one response per success status
 * with the schema of the entry, one response per error it can answer (the entry's `errors` and the `COMMON_ERRORS`
 * that apply) with the single error envelope, and who may call it: `security` for the credential, and
 * `x-mordomo-scope` - the only extension - for the scope a paired device must hold, which `security` cannot say.
 */
export function registerOpenApiRoute(app: FastifyInstance): void {
  let document: OpenApiDocument | null = null;
  bind(app, "openapi.get", async () => (document ??= openApiDocument(API)));
}

export type JsonSchema = Record<string, unknown>;

export interface OpenApiDocument {
  openapi: "3.1.0";
  info: {
    title: string;
    version: string;
    description: string;
    license: { name: string; url: string };
  };
  /** The API is served from the root of the origin that served the document. */
  servers: Array<{ url: string; description: string }>;
  paths: Record<string, Record<string, Record<string, unknown>>>;
  components: {
    securitySchemes: Record<string, unknown>;
    schemas: Record<string, JsonSchema>;
  };
}

/**
 * The named schemas by the zod definition that stands for them (the wire form of each: what a response carries), so
 * that where a response uses one, the document points at it.
 */
const NAME_OF = new Map<unknown, string>(
  Object.entries(NAMED_SCHEMAS).map(([name, schema]) => [wireSchema(schema)._zod.def, name]),
);

/**
 * `schema` as JSON Schema. `output` describes what a response carries; otherwise what a request may send (a key with a
 * default is optional). `except` is the named schema being described itself: its own body is not a pointer to itself.
 * `named` is false for a request part, which is not pointed at the components (those are the output types).
 */
function convert(
  schema: z.ZodType,
  output: boolean,
  except?: string,
  named = !output ? false : true,
): JsonSchema {
  return z.toJSONSchema(schema, {
    target: "draft-2020-12",
    io: output ? "output" : "input",
    reused: "inline",
    // `findUnexpressible` has already refused what has no JSON Schema.
    unrepresentable: "any",
    override: ({ zodSchema, jsonSchema }) => {
      const def = zodSchema._zod.def;
      const node = jsonSchema as JsonSchema;
      const replace = (value: JsonSchema) => {
        for (const key of Object.keys(node)) delete node[key];
        Object.assign(node, value);
      };
      // A flag in a query is the four texts it reads, not the boolean it becomes.
      if (def === QueryFlag._zod.def) return replace({ type: "string", enum: [...QUERY_FLAG_TEXTS] });
      const name = named ? NAME_OF.get(def) : undefined;
      if (name !== undefined && name !== except) return replace({ $ref: `#/components/schemas/${name}` });
      // The wire is closed by `checkResponse`, not by the schema: a reader accepts a key it does not know
      // (docs/events.md). Only an object declared strict closes.
      if (def.type === "object" && !(def as z.core.$ZodObjectDef).catchall) delete node.additionalProperties;
    },
  }) as JsonSchema;
}

/** zod types JSON Schema cannot express: a route that uses one cannot be described. */
const UNEXPRESSIBLE: Readonly<Record<string, string>> = {
  function: "ZodFunction",
  promise: "ZodPromise",
  symbol: "ZodSymbol",
  void: "ZodVoid",
  never: "ZodNever",
  nan: "ZodNaN",
  map: "ZodMap",
  set: "ZodSet",
};

/**
 * The name of the first zod type under `schema` that has no JSON Schema, or null. A recursive schema (a `z.lazy` that
 * reaches itself) has none either: the converter would write a pointer to itself where the recursion closes, and the
 * document has no place for it.
 */
export function findUnexpressible(schema: z.ZodType): string | null {
  const done = new Set<unknown>();
  const lazies = new Map<unknown, unknown>();
  const walk = (node: z.ZodType, path: Set<unknown>): string | null => {
    if (path.has(node)) return "ZodLazy (recursive)";
    if (done.has(node)) return null;
    const def = node._zod.def as unknown as Record<string, unknown> & { type: string };
    if (UNEXPRESSIBLE[def.type]) return UNEXPRESSIBLE[def.type]!;
    const children: unknown[] = [];
    for (const key of ["innerType", "element", "valueType", "keyType", "left", "right", "in", "out"])
      children.push(def[key]);
    if (def.type === "object") children.push(...Object.values(def.shape as Record<string, unknown>));
    if (def.type === "lazy") {
      // the getter may make a new schema on every call: one per node, or a recursion is never seen to close
      if (!lazies.has(def)) lazies.set(def, (def.getter as () => unknown)());
      children.push(lazies.get(def));
    }
    if (Array.isArray(def.options)) children.push(...def.options);
    if (Array.isArray(def.items)) children.push(...def.items);
    if (def.rest) children.push(def.rest);
    // A strict object has a `never` catch-all (no other key); any other one is a schema.
    const catchall = def.catchall as z.ZodType | undefined;
    if (catchall && catchall._zod.def.type !== "never") children.push(catchall);
    const next = new Set(path).add(node);
    for (const child of children) {
      if (child && typeof child === "object" && "_zod" in child) {
        const found = walk(child as z.ZodType, next);
        if (found) return found;
      }
    }
    done.add(node);
    return null;
  };
  return walk(schema, new Set());
}

/** The schema of a request part (`wire` false: its input type) or of what a response carries (`wire` true). */
function toJsonSchema(schema: z.ZodType, where: string, wire = false): JsonSchema {
  const bad = findUnexpressible(schema);
  if (bad) throw new Error(`${where}: ${bad} has no JSON Schema, so the route cannot be described`);
  const out = convert(wire ? wireSchema(schema) : schema, wire);
  // The schema is a node of the document, not a document: its dialect is the document's.
  delete out.$schema;
  return out;
}

const pathParameters = (path: string): string[] => [...path.matchAll(/:(\w+)/g)].map((m) => m[1]!);

/** The error envelope responses of an operation, one per status, listing each `error.code` the status can carry. */
function errorResponses(route: RouteDefinition): Record<string, unknown> {
  const byStatus = new Map<number, ErrorDoc[]>();
  for (const error of declaredErrors(route)) {
    const list = byStatus.get(error.status) ?? [];
    // The same (status, code) can be named by the entry and by the common list: one line.
    if (!list.some((e) => e.code === error.code)) list.push(error);
    byStatus.set(error.status, list);
  }
  const content = { "application/json": { schema: { $ref: "#/components/schemas/Error" } } };
  const out: Record<string, unknown> = {};
  for (const [status, errors] of [...byStatus].sort(([a], [b]) => a - b)) {
    out[String(status)] = {
      description:
        errors.length === 1
          ? `error.code ${errors[0]!.code}: ${errors[0]!.description}`
          : `error.code ${errors.map((e) => `${e.code} (${e.description})`).join("; ")}`,
      content,
      ...(status === 429
        ? {
            headers: {
              "Retry-After": {
                description: "Seconds until the next attempt counts",
                schema: { type: "integer" },
              },
            },
          }
        : {}),
    };
  }
  return out;
}

function operation(id: string, route: RouteDefinition): Record<string, unknown> {
  const where = `${route.method} ${route.path} (${id})`;
  const successes = Object.entries(route.responses);
  if (successes.length === 0)
    throw new Error(`${where}: no success response, so the route cannot be described`);
  for (const [status, spec] of successes) {
    const code = Number(status);
    if (!(code >= 200 && code < 300)) {
      throw new Error(
        `${where}: responses lists ${status}, which is no success status (an error goes in errors)`,
      );
    }
    if (!isRawResponse(spec) && !(typeof spec === "object" && spec !== null && "_zod" in spec)) {
      throw new Error(`${where}: the ${status} response is neither a schema nor a raw kind`);
    }
  }

  const parameters: unknown[] = [];
  const paramsSchema = route.params ? toJsonSchema(route.params, `${where} params`) : null;
  const paramProps = (paramsSchema?.properties ?? {}) as Record<string, JsonSchema>;
  for (const name of pathParameters(route.path)) {
    parameters.push({ name, in: "path", required: true, schema: paramProps[name] ?? { type: "string" } });
  }
  if (route.query) {
    const query = toJsonSchema(route.query, `${where} query`);
    const required = new Set((query.required ?? []) as string[]);
    for (const [name, schema] of Object.entries((query.properties ?? {}) as Record<string, JsonSchema>)) {
      // The credential in the URL is `security` (queryToken, streamTicket), not a parameter of the route.
      if ((name === "token" && route.queryToken) || (name === "ticket" && route.ticket)) continue;
      parameters.push({ name, in: "query", required: required.has(name), schema });
    }
  }

  const responses: Record<string, unknown> = {};
  successes.forEach(([status, spec], index) => {
    const headers =
      index === 0 && route.headers
        ? Object.fromEntries(
            Object.entries(route.headers).map(([name, description]) => [
              name,
              { description, schema: { type: "string" } },
            ]),
          )
        : undefined;
    if (isRawResponse(spec)) {
      const frame = spec.frame ? toJsonSchema(spec.frame, `${where} ${status} frame`, true) : null;
      responses[status] = {
        description: spec.description,
        content: Object.fromEntries(
          spec.contentTypes.map((type) => [
            type,
            spec.raw === "stream" && frame
              ? { schema: frame }
              : { schema: { type: "string", format: "binary" } },
          ]),
        ),
        ...(headers ? { headers } : {}),
      };
    } else {
      responses[status] = {
        description: "Success",
        content: { "application/json": { schema: toJsonSchema(spec, `${where} ${status}`, true) } },
        ...(headers ? { headers } : {}),
      };
    }
  });
  Object.assign(responses, errorResponses(route));

  const security = route.public
    ? []
    : [
        { localToken: [] },
        ...(route.queryToken ? [{ queryToken: [] }] : []),
        ...(route.ticket ? [{ streamTicket: [] }] : []),
      ];
  return {
    operationId: id,
    tags: [route.tag],
    summary: route.summary,
    parameters,
    ...(route.body
      ? {
          requestBody: {
            required: route.bodyOptional !== true,
            content: { "application/json": { schema: toJsonSchema(route.body, `${where} body`) } },
          },
        }
      : {}),
    security,
    ...(route.scope ? { "x-mordomo-scope": route.scope } : {}),
    responses,
  };
}

export function openApiDocument(table: Readonly<Record<string, RouteDefinition>>): OpenApiDocument {
  const paths: OpenApiDocument["paths"] = {};
  for (const [id, route] of Object.entries(table)) {
    const path = `/api/v1${route.path.slice("/api".length)}`.replace(/:(\w+)/g, "{$1}");
    (paths[path] ??= {})[route.method.toLowerCase()] = operation(id, route);
  }
  const schemas: Record<string, JsonSchema> = {};
  for (const [name, schema] of Object.entries(NAMED_SCHEMAS)) {
    // A named schema may name another one: it is described next to them, not inside them.
    const bad = findUnexpressible(schema);
    if (bad) throw new Error(`components.schemas.${name}: ${bad} has no JSON Schema`);
    const json = convert(wireSchema(schema), true, name);
    delete json.$schema;
    schemas[name] = json;
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "MordomoOS API",
      version: String(API_VERSION),
      license: {
        name: "FSL-1.1-ALv2",
        url: "https://github.com/tvpl/agentic-os/blob/main/LICENSE",
      },
      description:
        "Local API of MordomoOS. /api/v1 is the documented path; the unversioned /api is a deprecated alias. " +
        "Every route that is not public declares the scope that may call it (x-mordomo-scope): the owner (the local " +
        "token) calls all of them; a paired device calls those whose scope it holds - monitor, content, run or " +
        'approve - and never those marked "owner". The two event streams also take a one-use ticket from ' +
        "POST /api/v1/stream-tickets. Every status >= 400 is the single error envelope (components.schemas.Error). " +
        "The schemas describe what the server sends; a client must ignore a key it does not know (docs/events.md).",
    },
    servers: [{ url: "/", description: "The origin that served this document (the local service)" }],
    paths,
    components: {
      securitySchemes: {
        localToken: { type: "apiKey", in: "header", name: "x-mordomo-token" },
        queryToken: { type: "apiKey", in: "query", name: "token" },
        streamTicket: { type: "apiKey", in: "query", name: "ticket" },
      },
      schemas,
    },
  };
}
