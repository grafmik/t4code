import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { getNewProjectPathPreview } from "@t3tools/client-runtime/operations/projects";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  buildProjectCatalogView,
  type CatalogClone,
} from "@t3tools/client-runtime/state/project-catalog";
import {
  DELETE_EVERYWHERE_LABEL,
  projectWorkMention,
  removeFromMachineLabel,
} from "@t3tools/client-runtime/state/folder-removal";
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
import { type MouseEvent as ReactMouseEvent, type ReactNode, useState } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { newProjectId } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { useProjects, waitForProject } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { projectCatalog, projectThreadActivityAtom } from "../../state/projectCatalog";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  ITEM_ICON_CLASS,
} from "../CommandPalette.logic";
import { sourceControlHostIcon } from "../CommandPaletteAddProject";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { openProjectRemoval, type ProjectRemovalRequest } from "./ProjectRemovalDialog";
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
  const { environments } = useEnvironments();
  const environment = environments.find((candidate) => candidate.environmentId === environmentId);
  const removalEnvironmentId =
    environment?.serverConfig?.environment.capabilities.projectRemoval === true
      ? environmentId
      : null;
  const canRemove = useAtomValue(projectCatalog.remove.permissionAtom(removalEnvironmentId));
  const work = useEnvironmentQuery(
    removalEnvironmentId === null
      ? null
      : projectCatalog.work({ environmentId: removalEnvironmentId, input: {} }),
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
          work: work.data?.folders,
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
    at === null ? undefined : formatRelativeTimeLabel(new Date(at).toISOString(), messages, now);

  const openRemovalMenu =
    (
      request: Omit<ProjectRemovalRequest, "environmentId" | "everywhere">,
      hasRepository: boolean,
    ) =>
    async (event: ReactMouseEvent) => {
      const api = readLocalApi();
      if (removalEnvironmentId === null || !canRemove || api === undefined) return;
      event.preventDefault();
      const picked = await api.contextMenu.show(
        [
          ...("path" in request.target
            ? [
                {
                  id: "remove",
                  label: messages(removeFromMachineLabel(environment?.label ?? "")),
                  icon: "trash",
                },
              ]
            : []),
          ...(hasRepository
            ? [
                {
                  id: "delete",
                  label: messages(DELETE_EVERYWHERE_LABEL),
                  icon: "trash",
                  destructive: true,
                },
              ]
            : []),
        ],
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      );
      if (picked === null) return;
      openProjectRemoval({
        ...request,
        environmentId: removalEnvironmentId,
        everywhere: picked === "delete",
      });
    };

  /** What a row of a folder on disk says and offers beyond opening it. */
  const folderExtras = (
    folder: ProjectCatalogFolder | null,
    description: ReactNode,
  ): Partial<CommandPaletteActionItem> => {
    if (catalog === null || folder === null) return {};
    const mention = projectWorkMention(catalog.workOf(folder.path), messages);
    return {
      ...(mention === null
        ? {}
        : {
            description: (
              <>
                <span className="text-warning-foreground">{mention}</span>
                {description ? <> · {description}</> : null}
              </>
            ),
          }),
      openContextMenu: openRemovalMenu(
        { name: folder.name, target: { path: folder.path } },
        catalog.ownRepositories.some((own) => own.folder?.path === folder.path),
      ),
    };
  };

  const folderRows = (catalog?.folders ?? []).map((folder) => {
    const activeAt = folder.activeAt === null ? null : Date.parse(folder.activeAt);
    const timestamp = agoLabel(activeAt);
    return {
      activeAt,
      item: {
        kind: "action",
        value: `new-thread-in:folder:${folder.path}`,
        searchTerms: [folder.name],
        title: folder.name,
        description: folder.path,
        descriptionBelow: true,
        ...(timestamp === undefined ? {} : { timestamp }),
        icon: <FolderIcon className={ITEM_ICON_CLASS} />,
        run: () => openFolder(folder),
        ...folderExtras(folder, folder.path),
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
        value: `new-thread-in:repository:${repository.nameWithOwner}`,
        searchTerms: [name],
        title: name,
        description: repository.description ?? repository.nameWithOwner,
        descriptionBelow: true,
        ...(timestamp === undefined ? {} : { timestamp }),
        icon: sourceControlHostIcon(sourceControlClients.get(repository.provider), ITEM_ICON_CLASS),
        run: () => openClone(clone),
        openContextMenu: openRemovalMenu(
          { name, target: { nameWithOwner: repository.nameWithOwner } },
          true,
        ),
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

  /** Tells what the folder of each project still has to push, and offers to remove it. */
  const describeProjects = (
    items: ReadonlyArray<CommandPaletteActionItem>,
    projectsOf: (item: CommandPaletteActionItem) => ReadonlyArray<EnvironmentProject>,
  ): CommandPaletteActionItem[] =>
    items.map((item) => {
      const local = projectsOf(item).find((project) => project.environmentId === environmentId);
      const folder = local && catalog ? catalog.folderAt(local.workspaceRoot) : null;
      return { ...item, ...folderExtras(folder, item.description) };
    });

  /** Puts the folders among `items`, latest used first, and dates every row. */
  const mergeFolders = (
    items: ReadonlyArray<CommandPaletteActionItem>,
    projectsOf: (item: CommandPaletteActionItem) => ReadonlyArray<EnvironmentProject>,
  ): CommandPaletteActionItem[] => {
    if (catalog === null) return [...items];
    const projectRows = describeProjects(items, projectsOf).map((item) => {
      const times = projectsOf(item).flatMap((project) => [
        threadActivity.get(`${project.environmentId}:${project.id}`) ?? Number.NEGATIVE_INFINITY,
        (project.environmentId === environmentId
          ? catalog.activeAtOf(project.workspaceRoot)
          : null) ?? Number.NEGATIVE_INFINITY,
      ]);
      const latest = Math.max(Number.NEGATIVE_INFINITY, ...times);
      const activeAt = Number.isFinite(latest) ? latest : null;
      const timestamp = agoLabel(activeAt);
      return { activeAt, item: { ...item, ...(timestamp === undefined ? {} : { timestamp }) } };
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
    describeProjects,
    mergeFolders,
    repositoryGroups,
    restoreProject,
    queryGroups,
  };
}
