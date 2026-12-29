/**
 * Whether the service says it leaves things out of what it tells this device (the header `x-hidden-folders`, sent to
 * a paired device only). The owner's browser gets no such header.
 */
import { useSyncExternalStore } from "react";

let hidden = false;
const listeners = new Set<() => void>();

export function readHiddenHeader(headers: Headers | undefined): void {
  const value = headers?.get("x-hidden-folders");
  if (value === null || value === undefined || (value === "1") === hidden) return;
  hidden = value === "1";
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useHiddenNotice = (): boolean => useSyncExternalStore(subscribe, () => hidden);
