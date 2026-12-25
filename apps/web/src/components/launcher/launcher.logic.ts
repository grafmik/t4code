import type { ProjectCatalogView } from "@t3tools/client-runtime/state/project-catalog";
import { newProjectFolderName } from "@t3tools/shared/path";

import type { CommandPaletteActionItem, CommandPaletteGroup } from "../CommandPalette.logic";

export const LAUNCHER_REPOSITORIES_GROUP = "launcher-repositories";
export const LAUNCHER_QUERY_GROUP = "launcher-query";

const LAUNCH_ROWS_BESIDE_THREADS = 5;

/** Rows with a time come latest first, and those without one after them, in the order given. */
export function sortByActivity<T extends { readonly activeAt: number | null }>(
  rows: ReadonlyArray<T>,
): T[] {
  return rows.toSorted(
    (left, right) =>
      (right.activeAt ?? Number.NEGATIVE_INFINITY) - (left.activeAt ?? Number.NEGATIVE_INFINITY) ||
      0,
  );
}

/**
 * Lists what is on disk before what would be cloned, and keeps matching threads on screen below
 * the places a new thread could start in.
 */
export function arrangeLaunchGroups(
  groups: ReadonlyArray<CommandPaletteGroup>,
  launchGroups: ReadonlySet<string>,
): CommandPaletteGroup[] {
  const findsThreads = groups.some((group) => !launchGroups.has(group.value));
  const launching = groups
    .filter((group) => launchGroups.has(group.value))
    .toSorted(
      (left, right) =>
        Number(left.value === LAUNCHER_REPOSITORIES_GROUP) -
        Number(right.value === LAUNCHER_REPOSITORIES_GROUP),
    );
  const arranged = groups.map((group) =>
    launchGroups.has(group.value) ? launching.shift()! : group,
  );
  return arranged.map((group) =>
    findsThreads && launchGroups.has(group.value)
      ? { ...group, items: group.items.slice(0, LAUNCH_ROWS_BESIDE_THREADS) }
      : group,
  );
}

export type LauncherQueryTarget =
  | {
      readonly kind: "repository";
      readonly target: NonNullable<ReturnType<ProjectCatalogView["resolveRepository"]>>;
    }
  | { readonly kind: "new-project"; readonly name: string };

/** What the typed text could start besides the rows it matches. */
export function resolveLauncherQuery(
  query: string,
  catalog: Pick<ProjectCatalogView, "resolveRepository">,
  launchItems: ReadonlyArray<Pick<CommandPaletteActionItem, "searchTerms">>,
): LauncherQueryTarget | null {
  const text = query.trim();
  if (text.length === 0 || text.startsWith(">")) return null;
  const target = catalog.resolveRepository(text);
  if (target !== null) return { kind: "repository", target };
  // A path or half of `owner/name` is not a name.
  if (/[/\\]/.test(text)) return null;
  const folderName = newProjectFolderName(text);
  // A project's first two terms are its shown name and its title, either of which can be the folder's.
  const isTaken = launchItems.some(({ searchTerms }) =>
    searchTerms.slice(0, 2).some((name) => newProjectFolderName(name) === folderName),
  );
  return isTaken ? null : { kind: "new-project", name: text };
}
