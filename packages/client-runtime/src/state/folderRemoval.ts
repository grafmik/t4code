import type {
  ProjectFolderWork,
  ProjectRemovalError,
  ProjectRemovalInput,
  ProjectRemovalPlan,
} from "@t3tools/contracts/projectCatalog";
import { msg, part, plural, type M } from "gt-i18n";

type MessageResolver = M;
type Work = ProjectRemovalInput["work"];

const GRANT_DELETE_COMMAND = "gh auth refresh -h github.com -s delete_repo";

/** The unsaved work of a folder in a few words for its row; null when a row should stay quiet. */
export function projectWorkMention(
  work: ProjectFolderWork | null,
  resolve: MessageResolver,
): string | null {
  if (work === null) return null;
  const commits = work.unpushedCommits;
  const files = work.changedFiles;
  const parts = [
    ...(work.hasRemote ? [] : [resolve(msg("Never pushed"))]),
    ...(work.hasRemote && commits > 0
      ? [
          resolve(
            msg`${plural(
              { commits },
              {
                one: part`${{ commits }} commit to push`,
                other: part`${{ commits }} commits to push`,
              },
            )}`,
          ),
        ]
      : []),
    ...(files > 0
      ? [
          resolve(
            msg`${plural(
              { files },
              {
                one: part`${{ files }} file not committed`,
                other: part`${{ files }} files not committed`,
              },
            )}`,
          ),
        ]
      : []),
  ];
  return parts.length === 0 ? null : parts.join(" · ");
}

export interface ProjectRemovalNote {
  readonly key: string;
  readonly tone: "info" | "warning";
  readonly text: string;
  /** Names, paths or a command, shown as they are. */
  readonly details: ReadonlyArray<string>;
}

export interface ProjectRemovalChoice {
  readonly label: string;
  readonly work: Work;
}

export interface ProjectRemovalView {
  readonly summary: string;
  readonly notes: ReadonlyArray<ProjectRemovalNote>;
  /** Null when the folder or repository cannot go as things stand; the notes say why. */
  readonly primary: ProjectRemovalChoice | null;
  readonly secondary: ProjectRemovalChoice | null;
  readonly stopThreads: boolean;
}

export function projectRemovalTitle(
  input: { readonly name: string; readonly machine: string; readonly everywhere: boolean },
  resolve: MessageResolver,
): string {
  const { name, machine } = input;
  return input.everywhere
    ? resolve(msg`Delete ${{ name }} everywhere?`)
    : resolve(msg`Remove ${{ name }} from ${{ machine }}?`);
}

export const removeFromMachineLabel = (machine: string) => msg`Remove from ${{ machine }}`;
export const DELETE_EVERYWHERE_LABEL = msg("Delete everywhere…");

/** What a confirmation says about a plan, and what it offers to do. */
export function describeProjectRemoval(
  input: {
    readonly plan: ProjectRemovalPlan;
    readonly everywhere: boolean;
    readonly machine: string;
    /** Other machines that may hold a copy, which this removal does not reach. */
    readonly otherMachines: ReadonlyArray<string>;
  },
  resolve: MessageResolver,
): ProjectRemovalView {
  const { everywhere, machine, plan } = input;
  const { folder, repository } = plan;
  const notes: ProjectRemovalNote[] = [];
  const note = (
    key: string,
    tone: ProjectRemovalNote["tone"],
    text: string,
    details: ReadonlyArray<string> = [],
  ) => notes.push({ key, tone, text, details });

  const linked = folder !== null && folder.linkedCheckouts.length > 0;
  const forbidden = everywhere && repository?.canDelete !== true;
  if (linked) {
    note(
      "linked",
      "warning",
      resolve(msg("Other checkouts share this folder's history. Remove them first.")),
      folder.linkedCheckouts,
    );
  }
  if (everywhere && repository === null) {
    note(
      "not-yours",
      "warning",
      resolve(msg("This folder does not come from one of your GitHub repositories.")),
    );
  } else if (forbidden) {
    note(
      "not-permitted",
      "warning",
      resolve(
        msg`GitHub does not let ${{ machine }} delete repositories. Run this command there, then try again.`,
      ),
      [GRANT_DELETE_COMMAND],
    );
  }

  const savableFiles = folder === null ? 0 : folder.changedFiles - folder.unsavablePaths.length;
  const canSave = folder?.hasRemote === true && savableFiles + folder.unpushedCommits > 0;
  const onlyCopy = folder !== null && !folder.hasRemote;
  if (folder !== null) {
    if (folder.busyThreads.length > 0) {
      note(
        "busy",
        "warning",
        resolve(msg("An agent is working in this folder. It will be stopped.")),
        folder.busyThreads,
      );
    }
    if (folder.unpushedCommits > 0) {
      const commits = folder.unpushedCommits;
      note(
        "unpushed",
        "warning",
        resolve(
          msg`${plural(
            { commits },
            {
              one: part`${{ commits }} commit is only on ${{ machine }}`,
              other: part`${{ commits }} commits are only on ${{ machine }}`,
            },
          )}`,
        ),
        folder.unpushedBranches.map((branch) => `${branch.name} (${branch.commits})`),
      );
    }
    if (folder.changedFiles > 0) {
      const files = folder.changedFiles;
      note(
        "changed",
        "warning",
        resolve(
          msg`${plural(
            { files },
            {
              one: part`${{ files }} file is not committed`,
              other: part`${{ files }} files are not committed`,
            },
          )}`,
        ),
        [
          ...folder.changedPaths,
          ...(files > folder.changedPaths.length ? [`+${files - folder.changedPaths.length}`] : []),
        ],
      );
    }
    if (canSave && !everywhere && folder.unsavablePaths.length > 0) {
      note(
        "unsavable",
        "warning",
        resolve(
          msg("These look like secrets or separate repositories. Only the Trash will keep them."),
        ),
        folder.unsavablePaths,
      );
    }
    if (folder.stashes > 0) {
      const stashes = folder.stashes;
      note(
        "stashes",
        "warning",
        resolve(
          msg`${plural(
            { stashes },
            {
              one: part`${{ stashes }} stash cannot be pushed. Only the Trash will keep it.`,
              other: part`${{ stashes }} stashes cannot be pushed. Only the Trash will keep them.`,
            },
          )}`,
        ),
      );
    }
    if (folder.nestedRepositories.length > 0) {
      note(
        "nested",
        "warning",
        resolve(msg("This folder contains repositories. What they hold was not checked.")),
        folder.nestedRepositories,
      );
    }
    if (!folder.remoteReached) {
      note(
        "unreachable",
        "warning",
        resolve(msg("The remote did not answer, so this may be out of date.")),
      );
    }
  }
  if (everywhere && input.otherMachines.length > 0) {
    note(
      "other-machines",
      "info",
      resolve(msg("Copies on your other machines are neither checked nor removed.")),
      input.otherMachines,
    );
  }

  const branch = folder?.branch ?? "";
  const summary = everywhere
    ? folder === null
      ? resolve(
          msg`A copy with every branch goes to the Trash of ${{ machine }}. Then the repository is deleted from GitHub, with its issues, pull requests and releases.`,
        )
      : resolve(
          msg(
            "The folder goes to the Trash with every branch. Then the repository is deleted from GitHub, with its issues, pull requests and releases.",
          ),
        )
    : canSave
      ? resolve(
          msg`Saving commits this work on ${{ branch }}, rebases it on the remote and pushes it. Then the folder goes to the Trash. If a step fails, the folder stays.`,
        )
      : onlyCopy
        ? resolve(msg("There is no other copy. The Trash keeps this folder until you empty it."))
        : resolve(
            msg("Everything is pushed. The folder goes to the Trash, and you can clone it again."),
          );

  const nothingPending =
    folder === null ||
    (folder.hasRemote && folder.changedFiles + folder.unpushedCommits + folder.stashes === 0);
  const withoutSaving = {
    label: resolve(msg("Remove without saving")),
    work: "trash",
  } satisfies ProjectRemovalChoice;
  const primary: ProjectRemovalChoice | null =
    linked || forbidden
      ? null
      : everywhere
        ? { label: resolve(msg("Slide to delete")), work: nothingPending ? "none" : "trash" }
        : canSave
          ? { label: resolve(msg("Save and remove")), work: "save" }
          : nothingPending
            ? { label: resolve(msg("Remove")), work: "none" }
            : { label: resolve(msg("Move to the Trash")), work: "trash" };
  return {
    summary,
    notes,
    primary,
    secondary: primary?.work === "save" ? withoutSaving : null,
    stopThreads: folder !== null && folder.busyThreads.length > 0,
  };
}

/** What a failed removal left behind. The server's own detail says why. */
export function projectRemovalFailureTitle(reason: ProjectRemovalError["reason"] | null) {
  switch (reason) {
    case "changed":
      return msg("The folder changed in the meantime. Check it again.");
    case "repository-kept":
      return msg("The folder is in the Trash, but the repository is still on GitHub.");
    default:
      return msg("Nothing was removed.");
  }
}
