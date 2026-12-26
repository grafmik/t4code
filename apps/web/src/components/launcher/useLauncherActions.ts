import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  DELETE_EVERYWHERE_LABEL,
  removeFromMachineLabel,
} from "@t3tools/client-runtime/state/folder-removal";
import type { CatalogClone } from "@t3tools/client-runtime/state/project-catalog";
import {
  findProjectByPath,
  inferProjectTitleFromPath,
} from "@t3tools/client-runtime/state/projects";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { useRouter } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { newProjectId } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { useProjects, waitForProject } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { projectCatalog } from "../../state/projectCatalog";
import { projectEnvironment } from "../../state/projects";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { useAtomCommand } from "../../state/use-atom-command";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { openProjectRemoval, type ProjectRemovalRequest } from "./ProjectRemovalDialog";

const PROJECT_SYNC_TIMEOUT_MS = 6_000;

/** What a folder or repository of the catalog can do: start a thread, or be removed. */
export function useLauncherActions(input: {
  readonly environmentId: EnvironmentId | null;
  readonly openThread: (projectRef: ScopedProjectRef) => Promise<void>;
}) {
  const { environmentId } = input;
  const gt = useGT();
  const messages = useMessages();
  const router = useRouter();
  const { environments } = useEnvironments();
  const environment = environments.find((candidate) => candidate.environmentId === environmentId);
  const removalEnvironmentId =
    environment?.serverConfig?.environment.capabilities.projectRemoval === true
      ? environmentId
      : null;
  const canRemove = useAtomValue(projectCatalog.remove.permissionAtom(removalEnvironmentId));
  const projects = useProjects();
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const updateProject = useAtomCommand(projectEnvironment.update, { reportFailure: false });
  const startProjectClone = useAtomCommand(sourceControlEnvironment.startProjectClone, {
    reportFailure: false,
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

  /** Starts a thread in the folder's project, made or unarchived first when needed. */
  const openFolder = async (folderPath: string) => {
    if (environmentId === null) return;
    const { pathname } = router.latestLocation;
    const existing = findProjectByPath(
      projects.filter((project) => project.environmentId === environmentId),
      folderPath,
    );
    if (existing !== undefined) {
      const projectRef = scopeProjectRef(environmentId, existing.id);
      if (existing.archivedAt == null) return input.openThread(projectRef);
      const result = await updateProject({
        environmentId,
        input: { projectId: existing.id, archived: false },
      });
      if (result._tag === "Failure") return reportFailure(gt`Failed to unarchive project`, result);
      return openWhenSynced(projectRef, pathname);
    }
    const projectId = newProjectId();
    const result = await createProject({
      environmentId,
      input: {
        projectId,
        title: inferProjectTitleFromPath(folderPath),
        workspaceRoot: folderPath,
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

  return { openFolder, openClone, openRemovalMenu, removalEnvironmentId };
}
