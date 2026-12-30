import { projectWorkMention } from "@t3tools/client-runtime/state/folder-removal";
import {
  buildLauncherItems,
  type LauncherListItem,
  type LauncherRowItem,
  pickLauncherEnvironment,
} from "@t3tools/client-runtime/state/launcher-list";
import { buildProjectCatalogView } from "@t3tools/client-runtime/state/project-catalog";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMessages } from "gt-react";
import { type MouseEvent as ReactMouseEvent, useEffect, useEffectEvent, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { subscribeDocumentReturn } from "../../lib/documentActivity";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { projectCatalog } from "../../state/projectCatalog";
import {
  formatEnvironmentQueryError,
  useEnvironmentQueryData,
  useEnvironmentQueryRefresh,
  useEnvironmentQuerySelector,
} from "../../state/query";
import { useEnvironmentsWithScope } from "../../state/session";
import { useLauncherActions } from "./useLauncherActions";

const RETURN_REFRESH_MS = 60_000;
const NO_ITEMS: ReadonlyArray<LauncherListItem> = [];

const selectFailureCause = <A, E>(result: AsyncResult.AsyncResult<A, E>) =>
  result._tag === "Failure" ? result.cause : null;

function useLauncherEnvironmentId(input: {
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly excludedEnvironmentIds: ReadonlySet<EnvironmentId>;
}): EnvironmentId | null {
  const { environments } = useEnvironments();
  const projects = useProjects();
  const readable = useEnvironmentsWithScope(environments, AuthFilesystemReadScope);
  const writable = useEnvironmentsWithScope(environments, AuthSourceControlWriteScope);
  const operable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const environmentIds = environments
    .filter(
      ({ environmentId, connection, serverConfig }) =>
        !input.excludedEnvironmentIds.has(environmentId) &&
        connection.phase === "connected" &&
        serverConfig?.environment.capabilities.projectCatalog === true &&
        readable.has(environmentId) &&
        writable.has(environmentId) &&
        operable.has(environmentId),
    )
    .map(({ environmentId }) => environmentId);
  return pickLauncherEnvironment({
    environmentIds,
    preferred: input.primaryEnvironmentId,
    projects,
  });
}

/** Repositories and folders a thread can start in, listed after the sidebar's threads. */
export function useSidebarLauncher(input: {
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly excludedEnvironmentIds: ReadonlySet<EnvironmentId>;
  /** False asks the server nothing. */
  readonly enabled: boolean;
  readonly searchQuery: string;
  readonly openThread: (projectRef: ScopedProjectRef) => Promise<void>;
}) {
  const messages = useMessages();
  const launcherEnvironmentId = useLauncherEnvironmentId(input);
  const environmentId = input.enabled ? launcherEnvironmentId : null;
  const { openFolder, openClone, openRemovalMenu, removalEnvironmentId } = useLauncherActions({
    environmentId,
    openThread: input.openThread,
  });
  // The sidebar stays mounted, so its own scope lets the project picker still revalidate when it
  // opens, and a search revalidate when it starts.
  const mountScope = input.searchQuery.trim() === "" ? "sidebar" : "sidebar-search";
  const foldersAtom =
    environmentId === null
      ? null
      : projectCatalog.folders({ environmentId, input: {} }, mountScope);
  const repositoriesAtom =
    environmentId === null
      ? null
      : projectCatalog.repositories({ environmentId, input: {} }, mountScope);
  const workAtom =
    removalEnvironmentId === null
      ? null
      : projectCatalog.work({ environmentId: removalEnvironmentId, input: {} }, mountScope);
  // The data alone, so a refresh that brings the same lists does not render the sidebar.
  const folders = useEnvironmentQueryData(foldersAtom);
  const repositories = useEnvironmentQueryData(repositoriesAtom);
  const work = useEnvironmentQueryData(workAtom);
  const repositoriesFailure = useEnvironmentQuerySelector(repositoriesAtom, selectFailureCause);
  const { refresh: refreshFolders } = useEnvironmentQueryRefresh(foldersAtom);
  const { refresh: refreshRepositories } = useEnvironmentQueryRefresh(repositoriesAtom);
  const { refresh: refreshWork } = useEnvironmentQueryRefresh(workAtom);
  const [openingKey, setOpeningKey] = useState<string | null>(null);

  const refreshAll = useEffectEvent(() => {
    refreshFolders();
    refreshRepositories();
    refreshWork();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the window's return to re-read folders and repositories changed outside the app
  useEffect(() => {
    if (environmentId === null) return;
    let refreshedAt = Date.now();
    return subscribeDocumentReturn(() => {
      if (Date.now() - refreshedAt < RETURN_REFRESH_MS) return;
      refreshedAt = Date.now();
      refreshAll();
    });
  }, [environmentId]);

  const catalog =
    folders === null
      ? null
      : buildProjectCatalogView({
          folders,
          repositories: repositories?.repositories ?? [],
          projectRoots: [],
          work: work?.folders,
        });
  const items =
    environmentId === null || folders === null || catalog === null
      ? NO_ITEMS
      : buildLauncherItems({
          environmentId,
          catalog,
          mentionOf: (path) => projectWorkMention(catalog.workOf(path), messages),
          folders: folders.folders,
          repositoriesError:
            repositoriesFailure === null
              ? null
              : formatEnvironmentQueryError(repositoriesFailure, messages),
          searchQuery: input.searchQuery,
          newProject: null,
        });

  const open = useStableCallback(async ({ key, target }: LauncherRowItem) => {
    if (openingKey !== null) return;
    setOpeningKey(key);
    const opened =
      target.kind === "folder"
        ? openFolder(target.path)
        : openClone(target.clone).then(refreshFolders);
    await opened.finally(() => setOpeningKey(null));
  });

  const openContextMenu = useStableCallback((item: LauncherRowItem, event: ReactMouseEvent) => {
    const { target } = item;
    void openRemovalMenu(
      {
        name: item.title,
        target:
          target.kind === "folder"
            ? { path: target.path }
            : { nameWithOwner: target.clone.nameWithOwner },
      },
      item.provider !== null,
    )(event);
  });

  return {
    /** Whether a connected machine can list its folders and repositories at all. */
    isAvailable: launcherEnvironmentId !== null,
    rows: items.filter((item) => item.type === "launcher-row"),
    failure: items.find((item) => item.type === "launcher-notice")?.detail ?? null,
    openingKey,
    open,
    openContextMenu,
  };
}

export type SidebarLauncher = ReturnType<typeof useSidebarLauncher>;
