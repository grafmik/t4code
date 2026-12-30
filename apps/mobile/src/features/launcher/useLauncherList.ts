import { useAtomValue } from "@effect/atom-react";
import { projectWorkMention } from "@t3tools/client-runtime/state/folder-removal";
import {
  buildLauncherItems,
  type LauncherListItem,
  type LauncherNewProjectItem,
  type LauncherRowItem,
  pickLauncherEnvironment,
} from "@t3tools/client-runtime/state/launcher-list";
import { buildProjectCatalogView } from "@t3tools/client-runtime/state/project-catalog";
import {
  findProjectByPath,
  inferProjectTitleFromPath,
} from "@t3tools/client-runtime/state/projects";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts/auth";
import { type EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { Keyboard } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { useProjects, waitForProject } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { projectCatalog } from "../../state/projectCatalog";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentsWithScope } from "../../state/session";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { useAtomCommand } from "../../state/use-atom-command";

const PROJECT_SYNC_TIMEOUT_MS = 15_000;
const NO_ITEMS: ReadonlyArray<LauncherListItem> = [];

export type OpenLauncherProject = (project: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly cloning: boolean;
}) => void;

/** The machine whose folders and repositories are listed: the chosen one, else the one with most projects. */
function useLauncherEnvironmentId(selected: EnvironmentId | null): EnvironmentId | null {
  const { environments } = useEnvironments();
  const projects = useProjects();
  const readable = useEnvironmentsWithScope(environments, AuthFilesystemReadScope);
  const writable = useEnvironmentsWithScope(environments, AuthSourceControlWriteScope);
  const operable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const environmentIds = environments
    .filter(
      ({ environmentId, connection, serverConfig }) =>
        (selected === null || environmentId === selected) &&
        connection.phase === "connected" &&
        serverConfig?.environment.capabilities.projectCatalog === true &&
        readable.has(environmentId) &&
        writable.has(environmentId) &&
        operable.has(environmentId),
    )
    .map(({ environmentId }) => environmentId);
  return pickLauncherEnvironment({ environmentIds, preferred: selected, projects });
}

/** Repositories and folders a thread can start in, listed after the threads. */
export function useLauncherList(input: {
  readonly environmentId: EnvironmentId | null;
  readonly enabled: boolean;
  readonly searchQuery: string;
  readonly onOpenProject: OpenLauncherProject;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const { environments } = useEnvironments();
  const launcherEnvironmentId = useLauncherEnvironmentId(input.environmentId);
  const environmentId = input.enabled ? launcherEnvironmentId : null;
  const folders = useEnvironmentQuery(
    environmentId === null ? null : projectCatalog.folders({ environmentId, input: {} }),
  );
  const repositories = useEnvironmentQuery(
    environmentId === null ? null : projectCatalog.repositories({ environmentId, input: {} }),
  );
  const serverConfig = environments.find(
    (environment) => environment.environmentId === environmentId,
  )?.serverConfig;
  const canReportWork = serverConfig?.environment.capabilities.projectRemoval === true;
  const removalEnvironmentId = canReportWork ? environmentId : null;
  const work = useEnvironmentQuery(
    removalEnvironmentId === null
      ? null
      : projectCatalog.work({ environmentId: removalEnvironmentId, input: {} }),
  );
  const canRemove = useAtomValue(projectCatalog.remove.permissionAtom(removalEnvironmentId));
  const projects = useProjects();
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const updateProject = useAtomCommand(projectEnvironment.update, { reportFailure: false });
  const startProjectClone = useAtomCommand(sourceControlEnvironment.startProjectClone, {
    reportFailure: false,
  });
  const [openingKey, setOpeningKey] = useState<string | null>(null);
  const openingRef = useRef(false);

  const catalog =
    folders.data === null
      ? null
      : buildProjectCatalogView({
          folders: folders.data,
          repositories: repositories.data?.repositories ?? [],
          projectRoots: [],
          work: work.data?.folders,
        });
  const items =
    environmentId === null || folders.data === null || catalog === null
      ? NO_ITEMS
      : buildLauncherItems({
          environmentId,
          catalog,
          mentionOf: (path) => projectWorkMention(catalog.workOf(path), messages),
          folders: folders.data.folders,
          repositoriesError: repositories.error,
          searchQuery: input.searchQuery,
          newProject:
            // Until the account's repositories are known, the name may be one of theirs.
            serverConfig?.newProjectsRoot == null ||
            (repositories.data === null && repositories.error === null)
              ? null
              : {
                  parentDirectory: folders.data.ownRoot,
                  projectTitles: projects
                    .filter((project) => project.environmentId === environmentId)
                    .map(({ title }) => title),
                },
        });

  const succeeded = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(title, error instanceof Error ? error.message : undefined);
    }
    return false;
  };

  /** The project to open for a row, made, unarchived or cloned as needed. */
  const resolveProject = async (item: LauncherRowItem): Promise<ProjectId | null> => {
    const { target } = item;
    if (target.kind === "clone") {
      const result = await startProjectClone({
        environmentId: item.environmentId,
        input: {
          ...target.clone.source,
          projectId: ProjectId.make(uuidv4()),
          title: inferProjectTitleFromPath(target.clone.destinationPath),
          createdAt: new Date().toISOString(),
          destinationPath: target.clone.destinationPath,
        },
      });
      if (!succeeded(gt`Could not start the clone.`, result)) return null;
      // A project that already had this folder keeps its own id.
      return result._tag === "Success" ? result.value.projectId : null;
    }
    const existing = findProjectByPath(
      projects.filter((project) => project.environmentId === item.environmentId),
      target.path,
    );
    if (existing !== undefined) {
      if (existing.archivedAt == null) return existing.id;
      const result = await updateProject({
        environmentId: item.environmentId,
        input: { projectId: existing.id, archived: false },
      });
      return succeeded(gt`Project not added`, result) ? existing.id : null;
    }
    const projectId = ProjectId.make(uuidv4());
    const result = await createProject({
      environmentId: item.environmentId,
      input: {
        projectId,
        title: inferProjectTitleFromPath(target.path),
        workspaceRoot: target.path,
        createWorkspaceRootIfMissing: false,
        defaultModelSelection: null,
      },
    });
    return succeeded(gt`Project not added`, result) ? projectId : null;
  };

  const activeRouteKey = () => {
    const state = navigation.getState();
    return state?.routes[state.index]?.key;
  };

  const open = async (item: LauncherRowItem) => {
    if (openingRef.current) return;
    openingRef.current = true;
    setOpeningKey(item.key);
    const origin = activeRouteKey();
    const projectId = await resolveProject(item);
    // The draft sends the reader back to the project chooser when its project has not arrived.
    const project =
      projectId === null
        ? null
        : await waitForProject(
            { environmentId: item.environmentId, projectId },
            PROJECT_SYNC_TIMEOUT_MS,
          );
    openingRef.current = false;
    setOpeningKey(null);
    if (project === null || activeRouteKey() !== origin) return;
    input.onOpenProject({
      environmentId: item.environmentId,
      projectId: project.id,
      title: project.title,
      cloning: item.target.kind === "clone",
    });
  };

  const remove = (item: LauncherRowItem, everywhere: boolean) => {
    // A search field left focused would bring the keyboard back over the sheet.
    Keyboard.dismiss();
    navigation.navigate("ProjectRemoval", {
      environmentId: item.environmentId,
      name: item.title,
      everywhere,
      ...(item.target.kind === "folder"
        ? { path: item.target.path }
        : { nameWithOwner: item.target.clone.nameWithOwner }),
    });
  };

  const nameProject = (item: LauncherNewProjectItem) => {
    Keyboard.dismiss();
    navigation.navigate("AddProjectNew", { environmentId: item.environmentId, name: item.name });
  };

  return { items, open, openingKey, nameProject, remove: canRemove ? remove : null };
}
