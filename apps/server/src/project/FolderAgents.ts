import { CommandId, MessageId, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProjectRemovalError } from "@t3tools/contracts/projectCatalog";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as SharedCheckoutGuard from "../git/sharedCheckoutGuard.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import type { CheckoutConflictError } from "./CheckoutWork.ts";
import * as ProjectService from "./ProjectService.ts";

const STOP_TIMEOUT_MS = 20_000;

/** The agents and projects of a folder that is about to go. */
export class FolderAgents extends Context.Service<
  FolderAgents,
  {
    /** Titles of the threads working in the folder or in a project inside it. */
    readonly busyThreads: (
      folder: string,
    ) => Effect.Effect<ReadonlyArray<string>, ProjectRemovalError>;
    readonly stop: (folder: string) => Effect.Effect<void, ProjectRemovalError>;
    /** Starts a thread in the folder whose agent redoes the rebase, resolves it and pushes. */
    readonly resolveConflict: (
      folder: string,
      conflict: CheckoutConflictError,
    ) => Effect.Effect<
      { readonly projectId: ProjectId; readonly threadId: ThreadId },
      ProjectRemovalError
    >;
    /** Leaves their threads readable. */
    readonly archiveProjects: (folder: string) => Effect.Effect<void, ProjectRemovalError>;
  }
>()("t3/project/FolderAgents") {}

const refuse = (reason: ProjectRemovalError["reason"], detail: string) =>
  new ProjectRemovalError({ reason, detail });

const refuseWith = (reason: ProjectRemovalError["reason"], detail: string) => (cause: unknown) =>
  new ProjectRemovalError({ reason, detail, cause });

const conflictPrompt = (conflict: CheckoutConflictError) =>
  [
    `The local commits of the branch \`${conflict.branch}\` conflict with \`${conflict.upstream}\`, so they are not pushed yet.`,
    ...(conflict.files.length === 0
      ? []
      : [`Git stopped on: ${conflict.files.map((file) => `\`${file}\``).join(", ")}.`]),
    `The attempt was undone, so the checkout is as it was. Rebase \`${conflict.branch}\` on \`${conflict.upstream}\` and resolve the conflicts, keeping what both sides intended. If a quick check shows it still builds, run it. Then push \`${conflict.branch}\` without forcing, and leave the folder on the branch it is on now.`,
    `Keep every commit listed by \`git log ${conflict.upstream}..${conflict.branch}\`, and no other. The refs under \`refs/t3\` are snapshots of the app: never put them on a branch or push them.`,
    "Do not create another branch. If a conflict is ambiguous, ask me.",
  ].join("\n\n");

const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;
  const path = yield* Path.Path;
  const guard =
    yield* Effect.context<Effect.Services<ReturnType<typeof SharedCheckoutGuard.busyThreadsAt>>>();
  const commandId = (label: string) =>
    random.uuidV4().pipe(Effect.map((id) => CommandId.make(`project-removal:${label}:${id}`)));

  const isWithin = (candidate: string, folder: string) => {
    const relative = path.relative(folder, candidate);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  };

  const projectsIn = (folder: string) =>
    projects.snapshot.pipe(
      Effect.map((snapshot) =>
        snapshot.projects.filter(
          (project) => project.deletedAt === null && isWithin(project.workspaceRoot, folder),
        ),
      ),
      Effect.mapError(refuseWith("busy", "T3 Code could not read its projects.")),
    );

  // A folder can hold the checkouts of several projects.
  const busyThreadsIn = Effect.fn("FolderAgents.busyThreadsIn")(function* (folder: string) {
    const roots = new Set([
      folder,
      ...(yield* projectsIn(folder)).map((project) => project.workspaceRoot),
    ]);
    const busy = yield* Effect.forEach([...roots], (root) =>
      SharedCheckoutGuard.busyThreadsAt(root).pipe(Effect.provideContext(guard)),
    );
    return [...new Map(busy.flat().map((thread) => [thread.id, thread])).values()];
  });

  const stop: FolderAgents["Service"]["stop"] = Effect.fn("FolderAgents.stop")(function* (
    folder: string,
  ) {
    const busy = yield* busyThreadsIn(folder);
    yield* Effect.forEach(
      busy,
      (thread) =>
        Effect.gen(function* () {
          const target = { projectId: thread.projectId, threadId: thread.id };
          yield* threads.interruptThread({
            ...target,
            commandId: yield* commandId("interrupt"),
            reason: "The folder is being removed.",
          });
          yield* threads.waitForThread({ ...target, timeoutMs: STOP_TIMEOUT_MS });
        }).pipe(
          Effect.mapError(refuseWith("busy", `The agent of “${thread.title}” did not stop.`)),
        ),
      { concurrency: "unbounded", discard: true },
    );
    const left = busy.length === 0 ? [] : yield* busyThreadsIn(folder);
    if (left.length > 0) {
      return yield* refuse("busy", `The agent of “${left[0]!.title}” is still working.`);
    }
  });

  const ensureProject = Effect.fn("FolderAgents.ensureProject")(function* (folder: string) {
    const existing = yield* projects.getByWorkspaceRoot(folder);
    if (Option.isNone(existing)) {
      return yield* projects.create({
        commandId: yield* commandId("project"),
        projectId: ProjectId.make(yield* random.uuidV4()),
        title: path.basename(folder),
        workspaceRoot: folder,
      });
    }
    if (existing.value.archivedAt == null) return existing.value;
    return yield* projects.update({
      commandId: yield* commandId("unarchive"),
      projectId: existing.value.id,
      archived: false,
    });
  });

  const resolveConflict: FolderAgents["Service"]["resolveConflict"] = Effect.fn(
    "FolderAgents.resolveConflict",
  )(
    function* (folder: string, conflict: CheckoutConflictError) {
      const project = yield* ensureProject(folder);
      const defaults = resolveProjectSettings(
        yield* settings.getSettings,
        project.id,
        project,
      ).settings;
      const { selection } = resolveNewThreadModelSelection({
        defaultSelection: defaults.defaultModelSelection,
        fallbackSelection: defaults.fallbackModelSelection,
        providers: yield* providers.getProviders,
        settings: defaults,
        projectId: project.id,
        now: DateTime.toEpochMillis(yield* DateTime.now),
      });
      if (selection === null || selection === undefined) {
        return yield* refuse("not-saved", `${conflict.message} No agent is set up to resolve it.`);
      }
      const { threadId } = yield* launches.launch({
        commandId: yield* commandId("resolve"),
        projectId: project.id,
        title: `Rebase ${conflict.branch} on ${conflict.upstream}`,
        titleRenamed: true,
        modelSelection: selection,
        runtimeMode: defaults.defaultRuntimeMode,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: {
          messageId: MessageId.make(yield* random.uuidV4()),
          text: conflictPrompt(conflict),
          attachments: [],
        },
        createdBy: "system",
        creationSource: "server",
      });
      return { projectId: project.id, threadId };
    },
    (effect, _folder, conflict) =>
      effect.pipe(
        Effect.mapError((cause) =>
          cause._tag === "ProjectRemovalError"
            ? cause
            : refuseWith("not-saved", `${conflict.message} No agent could be started.`)(cause),
        ),
      ),
  );

  const archiveProjects: FolderAgents["Service"]["archiveProjects"] = Effect.fn(
    "FolderAgents.archiveProjects",
  )(function* (folder) {
    for (const project of yield* projectsIn(folder)) {
      if (project.archivedAt != null) continue;
      yield* projects
        .update({ commandId: yield* commandId("archive"), projectId: project.id, archived: true })
        .pipe(Effect.mapError(refuseWith("busy", `${project.title} could not be archived.`)));
    }
  });

  const busyThreads: FolderAgents["Service"]["busyThreads"] = Effect.fn("FolderAgents.busyThreads")(
    function* (folder) {
      return (yield* busyThreadsIn(folder)).map((thread) => thread.title);
    },
  );

  return FolderAgents.of({
    busyThreads,
    stop,
    resolveConflict,
    archiveProjects,
  });
});

export const layer = Layer.effect(FolderAgents, make);
