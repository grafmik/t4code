import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonBlankString,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { SourceControlRepositoryInfo, SourceControlRepositoryVisibility } from "./sourceControl.ts";

/** A folder a thread can start in, whether or not it is a project yet. */
export const ProjectCatalogFolder = Schema.Struct({
  name: TrimmedNonEmptyString,
  path: NonBlankString,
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

export const ProjectCatalogRepositories = Schema.Struct({
  /** Last pushed first. */
  repositories: Schema.Array(SourceControlOwnRepository),
});
export type ProjectCatalogRepositories = typeof ProjectCatalogRepositories.Type;

/** What a catalog folder holds that no remote does. */
export const ProjectFolderWork = Schema.Struct({
  path: NonBlankString,
  /** False for a repository no remote was ever set for. */
  hasRemote: Schema.Boolean,
  changedFiles: NonNegativeInt,
  /** On every local branch, not only the one checked out. */
  unpushedCommits: NonNegativeInt,
  stashes: NonNegativeInt,
});
export type ProjectFolderWork = typeof ProjectFolderWork.Type;

export const ProjectCatalogWork = Schema.Struct({
  /** Only the repositories with something to lose; as of their last fetch. */
  folders: Schema.Array(ProjectFolderWork),
});
export type ProjectCatalogWork = typeof ProjectCatalogWork.Type;

/** A catalog folder, or a repository of the account that may have no folder here. */
export const ProjectRemovalTarget = Schema.Union([
  Schema.Struct({ path: NonBlankString }),
  Schema.Struct({ nameWithOwner: TrimmedNonEmptyString }),
]);
export type ProjectRemovalTarget = typeof ProjectRemovalTarget.Type;

export const ProjectRemovalFolder = Schema.Struct({
  ...ProjectFolderWork.fields,
  isRepository: Schema.Boolean,
  branch: Schema.NullOr(Schema.String),
  /** The first few, for the confirmation. */
  changedPaths: Schema.Array(Schema.String),
  /** Files that saving leaves out, because they look like secrets or are repositories themselves. */
  unsavablePaths: Schema.Array(Schema.String),
  unpushedBranches: Schema.Array(Schema.Struct({ name: Schema.String, commits: NonNegativeInt })),
  /** Repositories inside a folder that is none itself; what they hold is not checked. */
  nestedRepositories: Schema.Array(Schema.String),
  /** False when a remote did not answer, so the counts may be out of date. */
  remoteReached: Schema.Boolean,
  /** Other checkouts that would break without this folder, or the one this folder belongs to. */
  linkedCheckouts: Schema.Array(Schema.String),
  /** Titles of the threads whose agent is working in the folder. */
  busyThreads: Schema.Array(Schema.String),
});
export type ProjectRemovalFolder = typeof ProjectRemovalFolder.Type;

export const ProjectRemovalPlan = Schema.Struct({
  folder: Schema.NullOr(ProjectRemovalFolder),
  /** The account's repository the folder comes from; null when there is none to delete. */
  repository: Schema.NullOr(
    Schema.Struct({
      nameWithOwner: TrimmedNonEmptyString,
      /** False when the server's sign-in lacks the right to delete repositories. */
      canDelete: Schema.Boolean,
    }),
  ),
});
export type ProjectRemovalPlan = typeof ProjectRemovalPlan.Type;

export const ProjectRemovalInput = Schema.Struct({
  target: ProjectRemovalTarget,
  /** Also deletes the repository on its host. */
  everywhere: Schema.Boolean,
  /**
   * What the person agreed to for work no remote has. "none": they were told there is none, so
   * finding some refuses. "save": commit, rebase and push it first. "trash": only the Trash keeps it.
   */
  work: Schema.Literals(["none", "save", "trash"]),
  stopThreads: Schema.Boolean,
});
export type ProjectRemovalInput = typeof ProjectRemovalInput.Type;

export const ProjectRemovalResult = Schema.Union([
  Schema.Struct({ status: Schema.Literal("removed") }),
  /** Nothing was removed: an agent is resolving the conflicts and pushes when done. */
  Schema.Struct({
    status: Schema.Literal("resolving"),
    projectId: ProjectId,
    threadId: ThreadId,
  }),
]);
export type ProjectRemovalResult = typeof ProjectRemovalResult.Type;

export class ProjectRemovalError extends Schema.TaggedError<ProjectRemovalError>()(
  "ProjectRemovalError",
  {
    reason: Schema.Literals([
      "not-found",
      /** The folder changed since the plan was read. */
      "changed",
      "busy",
      "linked",
      "unreachable",
      "not-saved",
      "trash-failed",
      "not-permitted",
      /** The folder is in the Trash and the repository is still on its host. */
      "repository-kept",
    ]),
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}
