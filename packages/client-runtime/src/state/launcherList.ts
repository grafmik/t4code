import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { foldLatinDiacritics } from "@t3tools/shared/path";

import type { CatalogClone, ProjectCatalogView } from "./projectCatalog.ts";

export type LauncherTarget =
  | { readonly kind: "folder"; readonly path: string }
  | { readonly kind: "clone"; readonly clone: CatalogClone };

export interface LauncherRowItem {
  readonly type: "launcher-row";
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly detail: string | null;
  /** Work of the folder that no remote has; null when there is none. */
  readonly mention: string | null;
  /** The host whose mark the row shows; null for a folder that is no repository of the account. */
  readonly provider: SourceControlProviderKind | null;
  readonly target: LauncherTarget;
}

export type LauncherListItem =
  | { readonly type: "launcher-section"; readonly key: "launcher-section" }
  | { readonly type: "launcher-notice"; readonly key: "launcher-notice"; readonly detail: string }
  | LauncherRowItem;

export function isLauncherListItem(item: { readonly type: string }): item is LauncherListItem {
  return item.type.startsWith("launcher-");
}

export function launcherListItemsAreEqual(left: LauncherListItem, right: LauncherListItem) {
  if (left.key !== right.key) return false;
  if (left.type === "launcher-row" && right.type === "launcher-row") {
    return (
      left.title === right.title &&
      left.detail === right.detail &&
      left.mention === right.mention &&
      left.target.kind === right.target.kind
    );
  }
  return left.type !== "launcher-notice" || left.detail === (right as typeof left).detail;
}

/**
 * The machine whose folders and repositories are listed: `preferred` when it can list them, else the
 * one with most projects. A thread starts there, so the caller passes only machines that allow it.
 */
export function pickLauncherEnvironment(input: {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly preferred: EnvironmentId | null;
  readonly projects: ReadonlyArray<{ readonly environmentId: EnvironmentId }>;
}): EnvironmentId | null {
  const { environmentIds, preferred, projects } = input;
  if (preferred !== null && environmentIds.includes(preferred)) return preferred;
  const projectCount = (environmentId: EnvironmentId) =>
    projects.filter((project) => project.environmentId === environmentId).length;
  const [best] = [...environmentIds].sort(
    (left, right) => projectCount(right) - projectCount(left),
  );
  return best ?? null;
}

const fold = (text: string) => foldLatinDiacritics(text).toLowerCase();

/** The account's repositories, and in a search the other folders too, as rows to start a thread in. */
export function buildLauncherItems(input: {
  readonly environmentId: EnvironmentId;
  readonly catalog: Pick<ProjectCatalogView, "ownRepositories">;
  readonly folders: ReadonlyArray<{ readonly name: string; readonly path: string }>;
  readonly mentionOf: (folderPath: string) => string | null;
  readonly repositoriesError: string | null;
  readonly searchQuery: string;
}): ReadonlyArray<LauncherListItem> {
  const query = fold(input.searchQuery.trim());
  const { environmentId } = input;
  const repositories = input.catalog.ownRepositories.map(
    ({ repository, clone, folder }): LauncherRowItem => ({
      type: "launcher-row",
      key: `launcher-row:${environmentId}:${clone.destinationPath}`,
      environmentId,
      title: repository.nameWithOwner.split("/").at(-1)!,
      detail: repository.description?.trim() || null,
      mention: folder === null ? null : input.mentionOf(folder.path),
      provider: repository.provider,
      target: folder === null ? { kind: "clone", clone } : { kind: "folder", path: folder.path },
    }),
  );
  const repositoryFolders = new Set(
    input.catalog.ownRepositories.flatMap(({ folder }) => (folder === null ? [] : [folder.path])),
  );
  const folders =
    query === ""
      ? []
      : input.folders
          .filter(({ path }) => !repositoryFolders.has(path))
          .map(({ name, path }): LauncherRowItem => ({
            type: "launcher-row",
            key: `launcher-row:${environmentId}:${path}`,
            environmentId,
            title: name,
            mention: input.mentionOf(path),
            detail: path.replace(/^\/(?:Users|home)\/[^/]+/, "~"),
            provider: null,
            target: { kind: "folder", path },
          }));
  const rows = [...repositories, ...folders].filter(({ title }) => fold(title).includes(query));
  const notice: ReadonlyArray<LauncherListItem> =
    input.repositoriesError === null
      ? []
      : [{ type: "launcher-notice", key: "launcher-notice", detail: input.repositoriesError }];
  return rows.length + notice.length === 0
    ? []
    : [{ type: "launcher-section", key: "launcher-section" }, ...rows, ...notice];
}
