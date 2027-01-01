import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { foldLatinDiacritics, newProjectFolderName } from "@t3tools/shared/path";

import { getNewProjectPathPreview } from "../operations/projects.ts";
import type { CatalogClone, ProjectCatalogView } from "./projectCatalog.ts";

export type LauncherTarget =
  | { readonly kind: "folder"; readonly path: string }
  | { readonly kind: "clone"; readonly clone: CatalogClone };

/** The folder on the machine, or where the repository would be cloned; names its icon either way. */
export function launcherTargetPath(target: LauncherTarget): string {
  return target.kind === "folder" ? target.path : target.clone.destinationPath;
}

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

/** The project a search names when nothing on the machine or the account has that name. */
export interface LauncherNewProjectItem {
  readonly type: "launcher-new-project";
  readonly key: "launcher-new-project";
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly detail: string;
}

export type LauncherListItem =
  | { readonly type: "launcher-section"; readonly key: "launcher-section" }
  | { readonly type: "launcher-notice"; readonly key: "launcher-notice"; readonly detail: string }
  | LauncherRowItem
  | LauncherNewProjectItem;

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
  if (left.type === "launcher-new-project" && right.type === "launcher-new-project") {
    return (
      left.environmentId === right.environmentId &&
      left.name === right.name &&
      left.detail === right.detail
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
const abbreviateHome = (path: string) => path.replace(/^\/(?:Users|home)\/[^/]+/, "~");

/** The name typed text gives a new project; null for a path, half of `owner/name` or a taken name. */
export function resolveNewProjectName(
  query: string,
  takenNames: ReadonlyArray<string>,
): string | null {
  const name = query.trim();
  if (name === "" || /[/\\]/.test(name)) return null;
  const folderName = newProjectFolderName(name);
  return takenNames.some((taken) => newProjectFolderName(taken) === folderName) ? null : name;
}

/** The account's repositories, and in a search the other folders too, as rows to start a thread in. */
export function buildLauncherItems(input: {
  readonly environmentId: EnvironmentId;
  readonly catalog: Pick<ProjectCatalogView, "ownRepositories">;
  readonly folders: ReadonlyArray<{ readonly name: string; readonly path: string }>;
  readonly mentionOf: (folderPath: string) => string | null;
  readonly repositoriesError: string | null;
  readonly searchQuery: string;
  /** Where a searched name could become a project; null offers none. */
  readonly newProject: {
    readonly parentDirectory: string;
    readonly projectTitles: ReadonlyArray<string>;
  } | null;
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
            detail: abbreviateHome(path),
            provider: null,
            target: { kind: "folder", path },
          }));
  const rows = [...repositories, ...folders].filter(({ title }) => fold(title).includes(query));
  const notice: ReadonlyArray<LauncherListItem> =
    input.repositoriesError === null
      ? []
      : [{ type: "launcher-notice", key: "launcher-notice", detail: input.repositoriesError }];
  const listed: ReadonlyArray<LauncherListItem> =
    rows.length + notice.length === 0
      ? []
      : [{ type: "launcher-section", key: "launcher-section" }, ...rows, ...notice];
  if (input.newProject === null) return listed;
  const { parentDirectory, projectTitles } = input.newProject;
  const name = resolveNewProjectName(input.searchQuery, [
    ...projectTitles,
    ...input.folders.map((folder) => folder.name),
    ...repositories.map(({ title }) => title),
  ]);
  if (name === null) return listed;
  return [
    ...listed,
    {
      type: "launcher-new-project",
      key: "launcher-new-project",
      environmentId,
      name,
      detail: abbreviateHome(getNewProjectPathPreview(parentDirectory, name)),
    },
  ];
}
