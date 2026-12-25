import type { ProjectCatalogFolder, ProjectCatalogFolders, ProjectCatalogRepositories } from "@t3tools/contracts/projectCatalog";
import { SourceControlRepositoryError } from "@t3tools/contracts/sourceControl";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";

const DEFAULT_OWN_ROOT = "~/git";
const EXTERNAL_ROOT = "~/app";
const FOLDER_CONCURRENCY = 16;
const GITHUB = sourceControlDefinitions.get("github");

const ORIGIN_URL = /^\s*\[remote "origin"\]\s*$(?:\r?\n(?!\s*\[).*)*?\r?\n\s*url\s*=\s*(.+?)\s*$/mu;

/** The repository a Git config's `origin` names, in the spelling two URLs of it share. */
function originRepositoryKey(gitConfig: string): string | null {
  const url = ORIGIN_URL.exec(gitConfig)?.[1];
  return url === undefined ? null : repositoryKeyOf(url);
}

const repositoryKeyOf = (remoteUrl: string) =>
  sourceControlDefinitions.canonicalRepositoryKey(
    sourceControlDefinitions.repositoryKeyFromRemote(remoteUrl),
  );

/** What a thread could start on that is not a project yet: folders here, repositories on a host. */
export class ProjectCatalog extends Context.Service<
  ProjectCatalog,
  {
    /** Never fails: a root that is missing or unreadable has no folders. */
    readonly folders: Effect.Effect<ProjectCatalogFolders>;
    readonly repositories: Effect.Effect<ProjectCatalogRepositories, SourceControlRepositoryError>;
  }
>()("t3/project/ProjectCatalog") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const drivers = yield* SourceControlBuiltInDrivers.SourceControlDrivers;

  const modifiedAt = (target: string) =>
    fileSystem.stat(target).pipe(
      Effect.map((info) => Option.getOrNull(info.mtime)),
      Effect.orElseSucceed(() => null),
    );

  // One of up to hundreds per listing, inside the listing's own span.
  const readFolder = Effect.fnUntraced(function* (root: string, name: string) {
    const folder = path.join(root, name);
    // A link names a folder that is listed where it really is, or lives outside the roots.
    const isLink = yield* fileSystem.readLink(folder).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (isLink) return null;
    const info = yield* fileSystem.stat(folder).pipe(Effect.option);
    if (Option.isNone(info) || info.value.type !== "Directory") return null;
    const gitConfig = yield* fileSystem
      .readFileString(path.join(folder, ".git", "config"))
      .pipe(Effect.orElseSucceed(() => null));
    const activeAt =
      (yield* modifiedAt(path.join(folder, ".git", "logs", "HEAD"))) ??
      Option.getOrNull(info.value.mtime);
    return {
      name,
      path: folder,
      repositoryKey: gitConfig === null ? null : originRepositoryKey(gitConfig),
      activeAt: activeAt === null ? null : DateTime.formatIso(DateTime.makeUnsafe(activeAt)),
    } satisfies ProjectCatalogFolder;
  });

  const readRoot = Effect.fnUntraced(function* (root: string) {
    const names = yield* fileSystem
      .readDirectory(root)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    return yield* Effect.forEach(
      // Project roots are trimmed on decode, so a name with outer spaces would open another folder.
      names.filter((name) => !name.startsWith(".") && name.trim() === name),
      (name) => readFolder(root, name),
      { concurrency: FOLDER_CONCURRENCY },
    );
  });

  const folders = Effect.gen(function* () {
    const home = yield* HostProcess.HomeDirectory;
    const configured = yield* serverSettings.getSettings.pipe(
      Effect.map((settings) => settings.addProjectBaseDirectory),
      Effect.orElseSucceed(() => ""),
    );
    const resolveRoot = (root: string) => path.resolve(expandHomePath(root, home));
    const ownRoot = resolveRoot(configured || DEFAULT_OWN_ROOT);
    const externalRoot = resolveRoot(EXTERNAL_ROOT);
    const listed = yield* Effect.forEach([...new Set([ownRoot, externalRoot])], readRoot);
    return {
      ownRoot,
      externalRoot,
      folders: listed.flat().filter((folder) => folder !== null),
    } satisfies ProjectCatalogFolders;
  }).pipe(Effect.withSpan("ProjectCatalog.folders"));

  const repositories = Effect.gen(function* () {
    // Building a driver loads its module graph, and only GitHub's lists an account's repositories.
    const list = (yield* drivers.get(GITHUB.kind))?.listOwnRepositories;
    const listed =
      list === undefined || GITHUB.publicHost === null ? [] : yield* list(GITHUB.publicHost);
    return {
      repositories: listed.map((repository) => ({
        ...repository,
        repositoryKey: repositoryKeyOf(repository.sshUrl),
      })),
    } satisfies ProjectCatalogRepositories;
  }).pipe(
    Effect.mapError(
      (cause) =>
        new SourceControlRepositoryError({
          provider: cause.provider,
          operation: cause.operation,
          detail: cause.detail,
          cause,
        }),
    ),
    Effect.withSpan("ProjectCatalog.repositories"),
  );

  return ProjectCatalog.of({ folders, repositories });
});

export const layer = Layer.effect(ProjectCatalog, make);
