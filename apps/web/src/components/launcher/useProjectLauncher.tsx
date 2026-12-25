import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { getNewProjectPathPreview } from "@t3tools/client-runtime/operations/projects";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  buildProjectCatalogView,
  type CatalogClone,
} from "@t3tools/client-runtime/state/project-catalog";
import {
  findProjectByPath,
  inferProjectTitleFromPath,
} from "@t3tools/client-runtime/state/projects";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ProjectCatalogFolder } from "@t3tools/contracts/projectCatalog";
import { useRouter } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { FolderGit2Icon, FolderIcon } from "lucide-react";
import { useState } from "react";

import { newProjectId } from "../../lib/utils";
import { useProjects, waitForProject } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { projectCatalog, projectThreadActivityAtom } from "../../state/projectCatalog";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import {
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  ITEM_ICON_CLASS,
} from "../CommandPalette.logic";
import { sourceControlHostIcon } from "../CommandPaletteAddProject";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  LAUNCHER_QUERY_GROUP,
  LAUNCHER_REPOSITORIES_GROUP,
  resolveLauncherQuery,
  sortByActivity,
} from "./launcher.logic";

const PROJECT_SYNC_TIMEOUT_MS = 6_000;

function useCatalogEnvironmentId(environmentId: EnvironmentId | null): EnvironmentId | null {
  const { environments } = useEnvironments();
  const environment = environments.find((candidate) => candidate.environmentId === environmentId);
  return environment?.connection.phase === "connected" &&
    environment.serverConfig?.environment.capabilities.projectCatalog === true
    ? environmentId
    : null;
}

function useCatalogFolders(catalogEnvironmentId: EnvironmentId | null) {
  return useEnvironmentQuery(
    catalogEnvironmentId === null
      ? null
      : projectCatalog.folders({ environmentId: catalogEnvironmentId, input: {} }),
  );
}

/** Where a new project's folder goes on `environmentId`; null leaves it to the server. */
export function useNewProjectParent(environmentId: EnvironmentId | null): string | null {
  const catalogEnvironmentId = useCatalogEnvironmentId(environmentId);
  const folders = useCatalogFolders(catalogEnvironmentId);
  return catalogEnvironmentId === null ? null : (folders.data?.ownRoot ?? null);
}

/** Starts threads in folders and repositories that are not projects yet, making them projects. */
export function useProjectLauncher(input: {
  readonly environmentId: EnvironmentId | null;
  readonly openThread: (projectRef: ScopedProjectRef) => Promise<void>;
  readonly startNewProject: (name: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const router = useRouter();
  const [now] = useState(() => Date.now());
  const environmentId = useCatalogEnvironmentId(input.environmentId);
  const folders = useCatalogFolders(environmentId);
  const repositories = useEnvironmentQuery(
    environmentId === null ? null : projectCatalog.repositories({ environmentId, input: {} }),
  );
  const threadActivity = useAtomValue(projectThreadActivityAtom);
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const updateProject = useAtomCommand(projectEnvironment.update, { reportFailure: false });
  const startProjectClone = useAtomCommand(sourceControlEnvironment.startProjectClone, {
    reportFailure: false,
  });

  const catalog =
    environmentId === null || folders.data === null
      ? null
      : buildProjectCatalogView({
          folders: folders.data,
          repositories: repositories.data?.repositories ?? [],
          projectRoots: projects
            .filter((project) => project.archivedAt == null)
            .map((project) => project.workspaceRoot),
        });

  const reportFailure = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), messages) ?? gt`An error occurred.`,
      }),
    );
  };

  const openWhenSynced = async (projectRef: ScopedProjectRef, pathname: string) => {
    // Drafts are keyed by the stored project path, so the project has to arrive first.
    await waitForProject(projectRef, PROJECT_SYNC_TIMEOUT_MS).catch(() => null);
    if (router.latestLocation.pathname === pathname) await input.openThread(projectRef);
  };

  const openFolder = async (folder: ProjectCatalogFolder) => {
    if (environmentId === null) return;
    const { pathname } = router.latestLocation;
    const archived = findProjectByPath(projects, folder.path);
    if (archived !== undefined) {
      const result = await updateProject({
        environmentId,
        input: { projectId: archived.id, archived: false },
      });
      if (result._tag === "Failure") return reportFailure(gt`Failed to unarchive project`, result);
      return openWhenSynced(scopeProjectRef(environmentId, archived.id), pathname);
    }
    const projectId = newProjectId();
    const result = await createProject({
      environmentId,
      input: {
        projectId,
        title: inferProjectTitleFromPath(folder.path),
        workspaceRoot: folder.path,
        createWorkspaceRootIfMissing: false,
        defaultModelSelection: null,
      },
    });
    if (result._tag === "Failure") return reportFailure(gt`Failed to add project`, result);
    await openWhenSynced(scopeProjectRef(environmentId, projectId), pathname);
  };

  const openClone = async (clone: CatalogClone) => {
    if (environmentId === null) return;
    const { pathname } = router.latestLocation;
    const result = await startProjectClone({
      environmentId,
      input: {
        ...clone.source,
        projectId: newProjectId(),
        title: inferProjectTitleFromPath(clone.destinationPath),
        createdAt: new Date().toISOString(),
        destinationPath: clone.destinationPath,
      },
    });
    if (result._tag === "Failure") return reportFailure(gt`Clone failed`, result);
    // A project that already had this folder keeps its own id, so the answer names the one to open.
    await openWhenSynced(scopeProjectRef(environmentId, result.value.projectId), pathname);
  };

  const agoLabel = (at: number | null) =>
    at === null ? undefined : formatRelativeTimeLabel(new Date(at).toISOString(), now, messages);

  const folderRows = (catalog?.folders ?? []).map((folder) => {
    const activeAt = folder.activeAt === null ? null : Date.parse(folder.activeAt);
    const timestamp = agoLabel(activeAt);
    // A clone's folder can have another name than its repository, and is found by either.
    const repositoryName = folder.repositoryKey?.split(/[/:]/).at(-1) ?? folder.name;
    return {
      activeAt,
      item: {
        kind: "action",
        value: `new-thread-in:folder:${folder.path}`,
        searchTerms: [folder.name, repositoryName],
        title: folder.name,
        description:
          repositoryName === folder.name.toLowerCase()
            ? folder.path
            : `${folder.path} · ${repositoryName}`,
        descriptionBelow: true,
        ...(timestamp === undefined ? {} : { timestamp }),
        icon:
          folder.repositoryKey === null ? (
            <FolderIcon className={ITEM_ICON_CLASS} />
          ) : (
            <FolderGit2Icon className={ITEM_ICON_CLASS} />
          ),
        run: () => openFolder(folder),
      } satisfies CommandPaletteActionItem,
    };
  });

  const repositoryItems = (catalog?.repositories ?? []).map(
    ({ repository, clone }): CommandPaletteActionItem => {
      const timestamp = agoLabel(
        repository.pushedAt === null ? null : Date.parse(repository.pushedAt),
      );
      const name = repository.nameWithOwner.split("/").at(-1)!;
      return {
        kind: "action",
        value: `new-thread-in:repository:${repository.repositoryKey}`,
        searchTerms: [name],
        title: name,
        description: repository.description ?? repository.nameWithOwner,
        descriptionBelow: true,
        ...(timestamp === undefined ? {} : { timestamp }),
        icon: sourceControlHostIcon(sourceControlClients.get(repository.provider), ITEM_ICON_CLASS),
        run: () => openClone(clone),
      };
    },
  );
  const failedRepositoryItems: CommandPaletteActionItem[] =
    catalog === null || repositories.error === null
      ? []
      : [
          {
            kind: "action",
            value: "launcher:repositories-failed",
            searchTerms: [],
            title: gt`Your GitHub repositories could not be listed`,
            description: repositories.error,
            descriptionBelow: true,
            disabled: true,
            icon: sourceControlHostIcon(sourceControlClients.get("github"), ITEM_ICON_CLASS),
            run: async () => {},
          },
        ];
  const repositoryGroups: CommandPaletteGroup[] =
    repositoryItems.length + failedRepositoryItems.length === 0
      ? []
      : [
          {
            value: LAUNCHER_REPOSITORIES_GROUP,
            label: gt`On GitHub, cloned when you open them`,
            items: [...repositoryItems, ...failedRepositoryItems],
          },
        ];

  /** Puts the folders among `items`, latest used first, and dates every row. */
  const mergeFolders = (
    items: ReadonlyArray<CommandPaletteActionItem>,
    projectsOf: (item: CommandPaletteActionItem) => ReadonlyArray<EnvironmentProject>,
  ): CommandPaletteActionItem[] => {
    if (catalog === null) return [...items];
    const projectRows = items.map((item) => {
      const times = projectsOf(item).flatMap((project) => [
        threadActivity.get(`${project.environmentId}:${project.id}`) ?? Number.NEGATIVE_INFINITY,
        (project.environmentId === environmentId
          ? catalog.activeAtOf(project.workspaceRoot)
          : null) ?? Number.NEGATIVE_INFINITY,
      ]);
      const latest = Math.max(Number.NEGATIVE_INFINITY, ...times);
      const activeAt = Number.isFinite(latest) ? latest : null;
      const timestamp = agoLabel(activeAt);
      return { activeAt, item: timestamp === undefined ? item : { ...item, timestamp } };
    });
    return sortByActivity([...projectRows, ...folderRows]).map(({ item }) => item);
  };

  /** Clones a project whose folder is gone back into place; false when it needs no such thing. */
  const restoreProject = async (project: EnvironmentProject): Promise<boolean> => {
    const clone =
      project.environmentId === environmentId
        ? (catalog?.restoreOf(project.workspaceRoot) ?? null)
        : null;
    if (clone === null) return false;
    await openClone(clone);
    return true;
  };

  const queryGroups = (
    query: string,
    projectItems: ReadonlyArray<CommandPaletteActionItem>,
  ): CommandPaletteGroup[] => {
    if (catalog === null || folders.data === null) return [];
    const result = resolveLauncherQuery(query, catalog, [...projectItems, ...repositoryItems]);
    if (result === null) return [];
    const base = { kind: "action", searchTerms: [], descriptionBelow: true } as const;
    const { ownRoot } = folders.data;
    let item: CommandPaletteActionItem;
    if (result.kind === "new-project") {
      item = {
        ...base,
        value: "launcher:new-project",
        title: gt`New project “${{ name: result.name }}”...`,
        description: getNewProjectPathPreview(ownRoot, result.name),
        icon: <FolderGit2Icon className={ITEM_ICON_CLASS} />,
        keepOpen: true,
        run: async () => input.startNewProject(result.name),
      };
    } else if (result.target.kind === "folder") {
      const { folder } = result.target;
      item = {
        ...base,
        value: "launcher:repository",
        title: gt`New thread in ${{ name: folder.name }}`,
        description: folder.path,
        icon: <FolderGit2Icon className={ITEM_ICON_CLASS} />,
        run: async () => {
          const project = findProjectByPath(projects, folder.path);
          if (project === undefined || project.archivedAt != null) return openFolder(folder);
          await input.openThread(scopeProjectRef(project.environmentId, project.id));
        },
      };
    } else {
      const { clone } = result.target;
      item = {
        ...base,
        value: "launcher:repository",
        title: gt`Clone ${{ repository: clone.nameWithOwner }}`,
        description: clone.destinationPath,
        icon: <FolderGit2Icon className={ITEM_ICON_CLASS} />,
        run: () => openClone(clone),
      };
    }
    return [{ value: LAUNCHER_QUERY_GROUP, label: gt`Start something new`, items: [item] }];
  };

  return {
    /** False while the first folder list is on its way, so rows are not pinned in place without it. */
    isSettled: environmentId === null || catalog !== null || folders.error !== null,
    isAvailable: catalog !== null,
    mergeFolders,
    repositoryGroups,
    restoreProject,
    queryGroups,
  };
}
