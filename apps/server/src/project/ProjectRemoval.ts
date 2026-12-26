import {
  type ProjectCatalogWork,
  ProjectRemovalError,
  type ProjectRemovalFolder,
  type ProjectRemovalInput,
  type ProjectRemovalPlan,
  type ProjectRemovalResult,
  type ProjectRemovalTarget,
  type SourceControlOwnRepository,
} from "@t3tools/contracts/projectCatalog";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as CheckoutWork from "./CheckoutWork.ts";
import * as FolderAgents from "./FolderAgents.ts";
import * as ProjectCatalog from "./ProjectCatalog.ts";
import * as Trash from "./Trash.ts";

const SHOWN_PATHS = 8;
const COUNT_CONCURRENCY = 4;
const GITHUB = sourceControlDefinitions.get("github");

/** Removes a catalog folder, and on request its repository on GitHub, without losing work. */
export class ProjectRemoval extends Context.Service<
  ProjectRemoval,
  {
    /** Never fails: a folder Git cannot read is left out. */
    readonly work: Effect.Effect<ProjectCatalogWork>;
    readonly plan: (
      target: ProjectRemovalTarget,
    ) => Effect.Effect<ProjectRemovalPlan, ProjectRemovalError>;
    readonly remove: (
      input: ProjectRemovalInput,
    ) => Effect.Effect<ProjectRemovalResult, ProjectRemovalError>;
  }
>()("t3/project/ProjectRemoval") {}

const refuse = (reason: ProjectRemovalError["reason"], detail: string) =>
  new ProjectRemovalError({ reason, detail });

const refuseWith =
  (reason: ProjectRemovalError["reason"], detail: string) =>
  (cause: unknown): ProjectRemovalError =>
    new ProjectRemovalError({
      reason,
      detail: cause instanceof Error ? `${detail} ${cause.message}` : detail,
      cause,
    });

const repositoryKey = (url: string) =>
  sourceControlDefinitions
    .canonicalRepositoryKey(sourceControlDefinitions.repositoryKeyFromRemote(url))
    .toLowerCase();

const make = Effect.gen(function* () {
  const catalog = yield* ProjectCatalog.ProjectCatalog;
  const checkouts = yield* CheckoutWork.CheckoutWork;
  const agents = yield* FolderAgents.FolderAgents;
  const trash = yield* Trash.Trash;
  const drivers = yield* SourceControlBuiltInDrivers.SourceControlDrivers;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // One at a time: two removals of a folder would race each other to the Trash.
  const removing = yield* Semaphore.make(1);
  const scope = yield* Effect.scope;

  const isWithin = (candidate: string, folder: string) => {
    const relative = path.relative(folder, candidate);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  };

  const ownRepositories = catalog.repositories.pipe(
    Effect.map((listed) => listed.repositories),
    Effect.mapError(refuseWith("unreachable", "GitHub did not list your repositories.")),
  );

  const originRepository = Effect.fn("ProjectRemoval.originRepository")(function* (
    folder: string,
    repositories: ReadonlyArray<SourceControlOwnRepository>,
  ) {
    const origin = yield* checkouts.originUrl(folder).pipe(Effect.orElseSucceed(() => null));
    if (origin === null) return null;
    const key = repositoryKey(origin);
    return repositories.find((repository) => repositoryKey(repository.url) === key) ?? null;
  });

  const resolve = Effect.fn("ProjectRemoval.resolve")(function* (target: ProjectRemovalTarget) {
    const { folders, ownRoot } = yield* catalog.folders;
    if ("path" in target) {
      // Only what the catalog lists can go, whatever path a client sends.
      const folder = folders.find((candidate) => candidate.path === target.path);
      if (folder === undefined) {
        return yield* refuse("not-found", `${target.path} is no longer on this machine.`);
      }
      const isRepository = yield* fileSystem
        .exists(path.join(folder.path, ".git"))
        .pipe(Effect.orElseSucceed(() => false));
      // Offline, the folder can still go; its repository is just not offered.
      const repositories = isRepository
        ? yield* ownRepositories.pipe(Effect.orElseSucceed(() => []))
        : [];
      return {
        folder: folder.path,
        repository: yield* originRepository(folder.path, repositories),
      };
    }
    const repositories = yield* ownRepositories;
    const repository = repositories.find(
      ({ nameWithOwner }) => nameWithOwner.toLowerCase() === target.nameWithOwner.toLowerCase(),
    );
    if (repository === undefined) {
      return yield* refuse("not-found", `${target.nameWithOwner} is not one of your repositories.`);
    }
    const expected = path.join(ownRoot, repository.nameWithOwner.split("/").at(-1)!).toLowerCase();
    const folder = folders.find((candidate) => candidate.path.toLowerCase() === expected);
    if (folder === undefined) return { folder: null, repository };
    // A folder of that name that comes from elsewhere is not this repository's copy.
    const origin = yield* originRepository(folder.path, repositories);
    return {
      folder: folder.path,
      repository: origin?.nameWithOwner === repository.nameWithOwner ? repository : null,
    };
  });

  const deletion = Effect.suspend(() => drivers.get(GITHUB.kind)).pipe(
    Effect.map((driver) => {
      const deleteOwnRepository = driver?.deleteOwnRepository;
      return deleteOwnRepository === undefined || GITHUB.publicHost === null
        ? null
        : { ...deleteOwnRepository, host: GITHUB.publicHost };
    }),
  );
  const canDelete = deletion.pipe(
    Effect.flatMap((service) =>
      service === null ? Effect.succeed(false) : service.isPermitted(service.host),
    ),
    Effect.mapError(refuseWith("unreachable", "GitHub did not answer.")),
  );

  const readFolder = Effect.fn("ProjectRemoval.readFolder")(function* (
    folder: string,
    fetch: boolean,
  ) {
    const details = yield* checkouts
      .read(folder, { fetch })
      .pipe(Effect.mapError(refuseWith("not-saved", "Git could not read this folder.")));
    const busyThreads = yield* agents.busyThreads(folder);
    if (details === null) {
      const plain: ProjectRemovalFolder = {
        path: folder,
        isRepository: false,
        hasRemote: false,
        changedFiles: 0,
        unpushedCommits: 0,
        stashes: 0,
        branch: null,
        changedPaths: [],
        unsavablePaths: [],
        unpushedBranches: [],
        nestedRepositories: yield* checkouts.nestedRepositories(folder),
        remoteReached: true,
        linkedCheckouts: [],
        busyThreads,
      };
      return plain;
    }
    const repository: ProjectRemovalFolder = {
      path: folder,
      isRepository: true,
      nestedRepositories: [],
      busyThreads,
      ...details,
    };
    return repository;
  });

  const work = Effect.gen(function* () {
    const { folders } = yield* catalog.folders;
    const counted = yield* Effect.forEach(
      folders,
      (folder) => checkouts.count(folder.path).pipe(Effect.orElseSucceed(() => null)),
      { concurrency: COUNT_CONCURRENCY },
    );
    return {
      folders: counted.filter(
        (entry) =>
          entry !== null &&
          (!entry.hasRemote || entry.changedFiles + entry.unpushedCommits + entry.stashes > 0),
      ),
    } as ProjectCatalogWork;
  }).pipe(
    Effect.provideService(GitVcsDriver.BackgroundGitWork, true),
    Effect.withSpan("ProjectRemoval.work"),
  );

  const plan: ProjectRemoval["Service"]["plan"] = Effect.fn("ProjectRemoval.plan")(
    function* (target) {
      const { folder, repository } = yield* resolve(target);
      const read = folder === null ? null : yield* readFolder(folder, true);
      return {
        folder:
          read === null
            ? null
            : {
                ...read,
                changedPaths: read.changedPaths.slice(0, SHOWN_PATHS),
                unsavablePaths: read.unsavablePaths.slice(0, SHOWN_PATHS),
              },
        repository:
          repository === null
            ? null
            : {
                nameWithOwner: repository.nameWithOwner,
                canDelete: yield* canDelete.pipe(Effect.orElseSucceed(() => false)),
              },
      };
    },
  );

  /** Checks a folder again right before it goes, against what the person was told. */
  const settleWork = Effect.fn("ProjectRemoval.settleWork")(function* (
    folder: string,
    input: ProjectRemovalInput,
  ) {
    const before = yield* readFolder(folder, false);
    if (before.linkedCheckouts.length > 0) {
      return yield* refuse("linked", `${before.linkedCheckouts[0]} shares this folder's history.`);
    }
    if (input.work === "trash") return null;
    const pending = (read: ProjectRemovalFolder) =>
      read.unpushedCommits +
      read.changedPaths.filter((changed) => !read.unsavablePaths.includes(changed)).length;
    if (input.work === "none") {
      return before.hasRemote &&
        pending(before) + before.stashes + before.unsavablePaths.length === 0
        ? null
        : yield* refuse("changed", "Something changed in this folder. Check it again.");
    }
    const conflict = yield* checkouts
      .save(folder)
      .pipe(
        Effect.as(null),
        Effect.catchTags({ CheckoutConflictError: (conflict) => Effect.succeed(conflict) }),
        Effect.mapError(refuseWith("not-saved", "The work could not be saved.")),
      );
    if (conflict !== null) {
      return { status: "resolving", ...(yield* agents.resolveConflict(folder, conflict)) } as const;
    }
    if (pending(yield* readFolder(folder, false)) > 0) {
      return yield* refuse("not-saved", "Some work is still only in this folder after saving it.");
    }
    return null;
  });

  const trashMirror = Effect.fn("ProjectRemoval.trashMirror")(function* (
    repository: SourceControlOwnRepository,
  ) {
    const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-removed-" });
    const mirror = yield* checkouts.cloneMirror({
      url: `${repository.url}.git`,
      parent,
      name: `${repository.nameWithOwner.split("/").at(-1)!}.git`,
    });
    yield* trash.move(mirror);
  }, Effect.scoped);

  // A client that disconnects must not stop Git in the middle of a rebase, nor a removal halfway.
  const inBackground = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(removing.withPermits(1), Effect.forkIn(scope), Effect.flatMap(Fiber.join));

  const remove: ProjectRemoval["Service"]["remove"] = Effect.fn("ProjectRemoval.remove")(function* (
    input,
  ) {
    const { folder, repository } = yield* resolve(input.target);
    const service = yield* deletion;
    if (input.everywhere) {
      if (repository === null || service === null) {
        return yield* refuse(
          "not-permitted",
          "This folder does not come from your GitHub account.",
        );
      }
      if (!(yield* canDelete)) {
        return yield* refuse(
          "not-permitted",
          "GitHub does not let this machine delete repositories.",
        );
      }
    } else if (folder === null) {
      return yield* refuse("not-found", "This repository has no copy on this machine.");
    }

    if (folder !== null) {
      if ([config.baseDir, config.stateDir].some((own) => isWithin(own, folder))) {
        return yield* refuse("not-permitted", "T3 Code keeps its own data in this folder.");
      }
      if (input.stopThreads) yield* agents.stop(folder);
      const busy = yield* agents.busyThreads(folder);
      if (busy.length > 0) {
        return yield* refuse("busy", `The agent of “${busy[0]!}” is working in this folder.`);
      }
      const resolving = yield* settleWork(folder, input);
      if (resolving !== null) return resolving;
      if (input.everywhere) {
        yield* checkouts
          .completeHistory(folder)
          .pipe(
            Effect.mapError(
              refuseWith("unreachable", "The repository could not be copied before deleting it."),
            ),
          );
      }
    }

    if (folder !== null) {
      yield* trash
        .move(folder)
        .pipe(Effect.mapError(refuseWith("trash-failed", "Nothing was removed.")));
    }
    if (!input.everywhere || repository === null || service === null) {
      return { status: "removed" } as const;
    }
    if (folder === null) {
      yield* trashMirror(repository).pipe(
        Effect.mapError(
          refuseWith("trash-failed", "No copy could be kept, so nothing was deleted."),
        ),
      );
    }
    yield* service
      .run(service.host, repository.nameWithOwner)
      .pipe(
        Effect.mapError(
          refuseWith("repository-kept", `${repository.nameWithOwner} is still on GitHub.`),
        ),
      );
    if (folder !== null)
      yield* agents.archiveProjects(folder).pipe(Effect.ignoreCause({ log: true }));
    return { status: "removed" } as const;
  }, inBackground);

  return ProjectRemoval.of({ work, plan, remove });
});

export const layer = Layer.effect(ProjectRemoval, make).pipe(Layer.provide(CheckoutWork.layer));
