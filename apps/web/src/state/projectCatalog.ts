import { createProjectCatalogAtoms } from "@t3tools/client-runtime/state/project-catalog";
import { getThreadSortTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import * as Equal from "effect/Equal";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentThreadShells } from "./threads";

export const projectCatalog = createProjectCatalogAtoms(connectionAtomRuntime);

/** When each project's threads last got a message, by `environmentId:projectId`. */
export const projectThreadActivityAtom = Atom.make((get): ReadonlyMap<string, number> => {
  const activity = new Map<string, number>();
  for (const thread of get(environmentThreadShells.quietThreadShellsAtom)) {
    const key = `${thread.environmentId}:${thread.projectId}`;
    const at = getThreadSortTimestamp(thread, "updated_at");
    if (at > (activity.get(key) ?? Number.NEGATIVE_INFINITY)) activity.set(key, at);
  }
  return activity;
}).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("web:project-thread-activity"));
