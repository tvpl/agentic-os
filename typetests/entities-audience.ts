/**
 * cerebro-entidades-resumos, C159: the entity reader has no way to ask for the strict (non-owner) behaviour, because it is
 * the default; the owner opts in with `owner: true`. A caller that forgets the audience (the recall's fallback) therefore
 * reads as a device, a run or `mcp`, never as the owner.
 */
import {
  computeEntities,
  type DedupOptions,
  type EntityReader,
  type MentionRow,
} from "../core/src/memory/entities.js";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

// the options are the signature and the owner's opt-in, and nothing else
export type OptionsAreTheOwnersOptIn = Expect<Equal<keyof DedupOptions, "signature" | "owner">>;
// `owner` is the only switch, and it is `boolean | undefined`: leaving it out is allowed and is the strict reader
export type OwnerIsOptional = Expect<Equal<DedupOptions["owner"], boolean | undefined>>;

declare const rows: MentionRow[];
// the earlier switch, which a caller had to remember to set, is gone
// @ts-expect-error `mentionedAddsOnly` is no option any more: the strict reader is the default
computeEntities(rows, [], { mentionedAddsOnly: true });
// the owner's reader says so
computeEntities(rows, [], { owner: true });
computeEntities(rows, []);

// the reader's third argument is the owner's flag, not an audience's
declare const reader: EntityReader;
export type ReaderReadTakesTheOwnerFlag = Expect<
  Equal<Parameters<EntityReader["read"]>[2], boolean | undefined>
>;
reader.read("devices", () => true);
