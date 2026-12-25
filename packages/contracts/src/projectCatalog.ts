import * as Schema from "effect/Schema";

import { IsoDateTime, NonBlankString, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { SourceControlRepositoryInfo, SourceControlRepositoryVisibility } from "./sourceControl.ts";

/** A folder a thread can start in, whether or not it is a project yet. */
export const ProjectCatalogFolder = Schema.Struct({
  name: TrimmedNonEmptyString,
  path: NonBlankString,
  /** Compares equal to `ProjectCatalogRepository.repositoryKey` when it is that repository's clone. */
  repositoryKey: Schema.NullOr(TrimmedNonEmptyString),
  /** Its last commit, checkout or pull; for a folder without Git, its last change. */
  activeAt: Schema.NullOr(IsoDateTime),
});
export type ProjectCatalogFolder = typeof ProjectCatalogFolder.Type;

export const ProjectCatalogFolders = Schema.Struct({
  /** Where the account's own repositories and new projects go. */
  ownRoot: NonBlankString,
  /** Where other people's repositories go. */
  externalRoot: NonBlankString,
  folders: Schema.Array(ProjectCatalogFolder),
});
export type ProjectCatalogFolders = typeof ProjectCatalogFolders.Type;

/** What a host's driver knows of a repository the signed-in account owns. */
export const SourceControlOwnRepository = Schema.Struct({
  ...SourceControlRepositoryInfo.fields,
  visibility: SourceControlRepositoryVisibility,
  description: Schema.NullOr(Schema.String),
  pushedAt: Schema.NullOr(IsoDateTime),
});
export type SourceControlOwnRepository = typeof SourceControlOwnRepository.Type;

export const ProjectCatalogRepository = Schema.Struct({
  ...SourceControlOwnRepository.fields,
  repositoryKey: TrimmedNonEmptyString,
});
export type ProjectCatalogRepository = typeof ProjectCatalogRepository.Type;

export const ProjectCatalogRepositories = Schema.Struct({
  /** Last pushed first. */
  repositories: Schema.Array(ProjectCatalogRepository),
});
export type ProjectCatalogRepositories = typeof ProjectCatalogRepositories.Type;
