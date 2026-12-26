import type {
  ProjectCatalogFolder,
  ProjectCatalogFolders,
  ProjectCatalogRepositories,
  ProjectCatalogWork,
  ProjectFolderWork,
  SourceControlOwnRepository,
} from "@t3tools/contracts/projectCatalog";
import type { ProjectCloneStartInput } from "@t3tools/contracts/projectClone";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  getCloneDestinationPath,
  getCloneDirectoryName,
  getDefaultCloneUrl,
  normalizePastedCloneUrl,
} from "../operations/projects.ts";
import { sourceControlClients } from "../sourceControlClients.ts";
import { getBrowseParentPath } from "./projects.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

const FOLDERS_STALE_TIME_MS = 10_000;
const REPOSITORIES_STALE_TIME_MS = 60_000;
// Reading it runs Git in every folder.
const WORK_STALE_TIME_MS = 30_000;
// Outlives the picker, so it opens on the last list and refreshes behind it.
const IDLE_TTL_MS = 12 * 60 * 60_000;

export function createProjectCatalogAtoms<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, ER>,
) {
  return {
    folders: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:projects:catalog-folders",
      tag: WS_METHODS.projectsCatalogFolders,
      staleTimeMs: FOLDERS_STALE_TIME_MS,
      idleTtlMs: IDLE_TTL_MS,
    }),
    repositories: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:projects:catalog-repositories",
      tag: WS_METHODS.projectsCatalogRepositories,
      staleTimeMs: REPOSITORIES_STALE_TIME_MS,
      idleTtlMs: IDLE_TTL_MS,
    }),
    work: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:projects:catalog-work",
      tag: WS_METHODS.projectsCatalogWork,
      staleTimeMs: WORK_STALE_TIME_MS,
      idleTtlMs: IDLE_TTL_MS,
    }),
    // A confirmation must not open on what the folder held earlier.
    removalPlan: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:projects:removal-plan",
      tag: WS_METHODS.projectsRemovalPlan,
      staleTimeMs: 0,
      idleTtlMs: 0,
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:projects:remove-copy",
      tag: WS_METHODS.projectsRemoveCopy,
    }),
  };
}

export interface CatalogClone {
  readonly nameWithOwner: string;
  readonly source: Pick<ProjectCloneStartInput, "provider" | "repository" | "remoteUrl">;
  readonly destinationPath: string;
}

export type CatalogRepositoryTarget =
  | { readonly kind: "folder"; readonly folder: ProjectCatalogFolder }
  | { readonly kind: "clone"; readonly clone: CatalogClone };

export interface ProjectCatalogView {
  /** Folders that are not one of the given projects. */
  readonly folders: ReadonlyArray<ProjectCatalogFolder>;
  /** The account's repositories whose folder is neither on disk nor one of the given projects. */
  readonly repositories: ReadonlyArray<{
    readonly repository: SourceControlOwnRepository;
    readonly clone: CatalogClone;
  }>;
  /** Every repository of the account, last pushed first, with its folder when it is on disk. */
  readonly ownRepositories: ReadonlyArray<{
    readonly repository: SourceControlOwnRepository;
    readonly clone: CatalogClone;
    readonly folder: ProjectCatalogFolder | null;
  }>;
  readonly folderAt: (workspaceRoot: string) => ProjectCatalogFolder | null;
  readonly activeAtOf: (workspaceRoot: string) => number | null;
  /** What a folder holds that no remote does; null when nothing, or when that is not known. */
  readonly workOf: (workspaceRoot: string) => ProjectFolderWork | null;
  /** How to bring back a project whose folder is gone from the catalog's roots, if a repository can. */
  readonly restoreOf: (workspaceRoot: string) => CatalogClone | null;
  /** What `owner/name` or a repository URL names; null for any other text. */
  readonly resolveRepository: (text: string) => CatalogRepositoryTarget | null;
}

const repositoryKeyOf = (remoteUrl: string) =>
  sourceControlClients.canonicalRepositoryKey(
    sourceControlClients.repositoryKeyFromRemote(remoteUrl),
  );

// A repository's folder has its name, whose case GitHub, macOS and Windows all ignore.
const pathKey = (path: string) => normalizeProjectPathForComparison(path).toLowerCase();

const ownerOf = (nameWithOwner: string) => nameWithOwner.split("/", 1)[0]!.toLowerCase();

export function buildProjectCatalogView(input: {
  readonly folders: ProjectCatalogFolders;
  readonly repositories: ProjectCatalogRepositories["repositories"];
  readonly projectRoots: ReadonlyArray<string>;
  readonly work?: ProjectCatalogWork["folders"] | undefined;
}): ProjectCatalogView {
  const { ownRoot, externalRoot, folders } = input.folders;
  const projectRoots = new Set(input.projectRoots.map(pathKey));
  const folderByPath = new Map(folders.map((folder) => [pathKey(folder.path), folder]));
  const workByPath = new Map((input.work ?? []).map((work) => [pathKey(work.path), work]));
  const cloneOf = (repository: SourceControlOwnRepository): CatalogClone => ({
    nameWithOwner: repository.nameWithOwner,
    source: { remoteUrl: getDefaultCloneUrl(repository) },
    destinationPath: getCloneDestinationPath(
      ownRoot,
      getCloneDirectoryName(repository.nameWithOwner),
    ),
  });
  const ownRepositories = input.repositories.map((repository) => {
    const clone = cloneOf(repository);
    return { repository, clone, folder: folderByPath.get(pathKey(clone.destinationPath)) ?? null };
  });
  const absent = ownRepositories.filter(({ folder }) => folder === null);
  const catalogRoots = new Set([ownRoot, externalRoot].map(pathKey));

  return {
    folders: folders.filter((folder) => !projectRoots.has(pathKey(folder.path))),
    repositories: absent.filter(({ clone }) => !projectRoots.has(pathKey(clone.destinationPath))),
    ownRepositories,
    folderAt: (workspaceRoot) => folderByPath.get(pathKey(workspaceRoot)) ?? null,
    activeAtOf: (workspaceRoot) => {
      const activeAt = folderByPath.get(pathKey(workspaceRoot))?.activeAt;
      return activeAt == null ? null : Date.parse(activeAt);
    },
    workOf: (workspaceRoot) => workByPath.get(pathKey(workspaceRoot)) ?? null,
    restoreOf: (workspaceRoot) => {
      const key = pathKey(workspaceRoot);
      const parent = getBrowseParentPath(workspaceRoot);
      if (parent === null || !catalogRoots.has(pathKey(parent))) return null;
      return absent.find(({ clone }) => pathKey(clone.destinationPath) === key)?.clone ?? null;
    },
    resolveRepository: (text) => {
      const remoteUrl = normalizePastedCloneUrl(text);
      const provider = sourceControlClients.recognizeRemote(remoteUrl);
      const name = getCloneDirectoryName(remoteUrl);
      if (/\s/.test(remoteUrl) || provider === null || name.length === 0) return null;
      const key = repositoryKeyOf(remoteUrl);
      const nameWithOwner = key.split("/").slice(1).join("/");
      const listed = input.repositories.find(({ url }) => repositoryKeyOf(url) === key);
      const isOwn = input.repositories.some(
        (repository) => ownerOf(repository.nameWithOwner) === ownerOf(nameWithOwner),
      );
      const clone = listed
        ? cloneOf(listed)
        : {
            nameWithOwner,
            source: { remoteUrl },
            destinationPath: getCloneDestinationPath(isOwn ? ownRoot : externalRoot, name),
          };
      const folder = folderByPath.get(pathKey(clone.destinationPath));
      return folder === undefined ? { kind: "clone", clone } : { kind: "folder", folder };
    },
  };
}
