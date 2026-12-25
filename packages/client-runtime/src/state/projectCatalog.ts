import type { ProjectCatalogFolder, ProjectCatalogFolders, ProjectCatalogRepositories, ProjectCatalogRepository } from "@t3tools/contracts/projectCatalog";
import type { ProjectCloneStartInput } from "@t3tools/contracts/projectClone";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  getCloneDestinationPath,
  getCloneDirectoryName,
  getDefaultCloneUrl,
  normalizePastedCloneUrl,
} from "../operations/projects.ts";
import { sourceControlClients } from "../sourceControlClients.ts";
import { getBrowseParentPath } from "./projects.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

const FOLDERS_STALE_TIME_MS = 10_000;
const REPOSITORIES_STALE_TIME_MS = 60_000;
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
  /** The account's repositories with no clone among the folders and no project waiting for one. */
  readonly repositories: ReadonlyArray<{
    readonly repository: ProjectCatalogRepository;
    readonly clone: CatalogClone;
  }>;
  readonly activeAtOf: (workspaceRoot: string) => number | null;
  /** How to bring back a project whose folder is gone from the catalog's roots, if a repository can. */
  readonly restoreOf: (workspaceRoot: string) => CatalogClone | null;
  /** What `owner/name` or a repository URL names; null for any other text. */
  readonly resolveRepository: (text: string) => CatalogRepositoryTarget | null;
}

const repositoryKeyOf = (remoteUrl: string) =>
  sourceControlClients.canonicalRepositoryKey(
    sourceControlClients.repositoryKeyFromRemote(remoteUrl),
  );

const ownerOf = (nameWithOwner: string) => nameWithOwner.split("/", 1)[0]!.toLowerCase();

export function buildProjectCatalogView(input: {
  readonly folders: ProjectCatalogFolders;
  readonly repositories: ProjectCatalogRepositories["repositories"];
  readonly projectRoots: ReadonlyArray<string>;
}): ProjectCatalogView {
  const { ownRoot, externalRoot, folders } = input.folders;
  const pathKey = normalizeProjectPathForComparison;
  const projectRoots = new Set(input.projectRoots.map(pathKey));
  const folderByPath = new Map(folders.map((folder) => [pathKey(folder.path), folder]));
  const folderByRepository = new Map(
    folders.flatMap((folder) =>
      folder.repositoryKey === null ? [] : [[folder.repositoryKey, folder] as const],
    ),
  );
  const cloneOf = (repository: ProjectCatalogRepository): CatalogClone => ({
    nameWithOwner: repository.nameWithOwner,
    source: { remoteUrl: getDefaultCloneUrl(repository) },
    destinationPath: getCloneDestinationPath(
      ownRoot,
      getCloneDirectoryName(repository.nameWithOwner),
    ),
  });
  const absent = input.repositories
    .filter((repository) => !folderByRepository.has(repository.repositoryKey))
    .map((repository) => ({ repository, clone: cloneOf(repository) }));
  const catalogRoots = new Set([ownRoot, externalRoot].map(pathKey));

  return {
    folders: folders.filter((folder) => !projectRoots.has(pathKey(folder.path))),
    repositories: absent.filter(({ clone }) => !projectRoots.has(pathKey(clone.destinationPath))),
    activeAtOf: (workspaceRoot) => {
      const activeAt = folderByPath.get(pathKey(workspaceRoot))?.activeAt;
      return activeAt == null ? null : Date.parse(activeAt);
    },
    restoreOf: (workspaceRoot) => {
      const key = pathKey(workspaceRoot);
      const parent = getBrowseParentPath(workspaceRoot);
      if (parent === null || !catalogRoots.has(pathKey(parent)) || folderByPath.has(key)) {
        return null;
      }
      return absent.find(({ clone }) => pathKey(clone.destinationPath) === key)?.clone ?? null;
    },
    resolveRepository: (text) => {
      const remoteUrl = normalizePastedCloneUrl(text);
      const provider = sourceControlClients.recognizeRemote(remoteUrl);
      const name = getCloneDirectoryName(remoteUrl);
      if (/\s/.test(remoteUrl) || provider === null || name.length === 0) return null;
      const key = repositoryKeyOf(remoteUrl);
      const folder = folderByRepository.get(key);
      if (folder !== undefined) return { kind: "folder", folder };
      const own = absent.find(({ repository }) => repository.repositoryKey === key);
      if (own !== undefined) return { kind: "clone", clone: own.clone };
      const nameWithOwner = key.split("/").slice(1).join("/");
      const isOwn = input.repositories.some(
        (repository) => ownerOf(repository.nameWithOwner) === ownerOf(nameWithOwner),
      );
      return {
        kind: "clone",
        clone: {
          nameWithOwner,
          source: { remoteUrl },
          destinationPath: getCloneDestinationPath(isOwn ? ownRoot : externalRoot, name),
        },
      };
    },
  };
}
