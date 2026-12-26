import { GitCommandError } from "@t3tools/contracts/git";
import type { ProjectFolderWork } from "@t3tools/contracts/projectCatalog";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

const FETCH_TIMEOUT_MS = 60_000;
const NETWORK_TIMEOUT_MS = 15 * 60_000;
const MAX_NESTED_REPOSITORIES = 20;
const NESTED_REPOSITORY_DEPTH = 2;
const COMMIT_MESSAGE = "chore: save work in progress";

// Saving commits every changed file, and these must not reach a remote because of it.
const SECRET_FILE =
  /(^|\/)(\.env(\..+)?|\.envrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)|credentials(\.json)?|[^/]+\.(pem|key|p12|pfx|jks|keystore))$/i;
const SECRET_TEMPLATE = /\.(example|sample|template|dist)$/i;

/** Replaying the local commits stopped on conflicts. The checkout is back as it was. */
export class CheckoutConflictError extends Schema.TaggedError<CheckoutConflictError>()(
  "CheckoutConflictError",
  {
    branch: Schema.String,
    upstream: Schema.String,
    files: Schema.Array(Schema.String),
  },
) {
  override get message(): string {
    return `${this.branch} conflicts with ${this.upstream}.`;
  }
}

export class CheckoutNotSavableError extends Schema.TaggedError<CheckoutNotSavableError>()(
  "CheckoutNotSavableError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export interface CheckoutDetails extends Omit<ProjectFolderWork, "path"> {
  readonly branch: string | null;
  readonly changedPaths: ReadonlyArray<string>;
  readonly unsavablePaths: ReadonlyArray<string>;
  readonly unpushedBranches: ReadonlyArray<{ readonly name: string; readonly commits: number }>;
  readonly remoteReached: boolean;
  readonly linkedCheckouts: ReadonlyArray<string>;
}

export class CheckoutWork extends Context.Service<
  CheckoutWork,
  {
    /** The counts alone, from what was last fetched; null where there is no repository. */
    readonly count: (cwd: string) => Effect.Effect<ProjectFolderWork | null, GitCommandError>;
    readonly read: (
      cwd: string,
      options: { readonly fetch: boolean },
    ) => Effect.Effect<CheckoutDetails | null, GitCommandError>;
    readonly nestedRepositories: (folder: string) => Effect.Effect<ReadonlyArray<string>>;
    readonly originUrl: (cwd: string) => Effect.Effect<string | null, GitCommandError>;
    /**
     * Commits what is changed on the branch checked out, replays it on the upstream and pushes
     * every local branch. Never forces a push and never makes a branch.
     */
    readonly save: (
      cwd: string,
    ) => Effect.Effect<void, GitCommandError | CheckoutConflictError | CheckoutNotSavableError>;
    /** Brings every branch and tag of the remotes into the folder, so it holds the whole history. */
    readonly completeHistory: (cwd: string) => Effect.Effect<void, GitCommandError>;
    readonly cloneMirror: (input: {
      readonly url: string;
      readonly parent: string;
      readonly name: string;
    }) => Effect.Effect<string, GitCommandError>;
  }
>()("t3/project/CheckoutWork") {}

const lines = (text: string) => text.split("\n").filter((line) => line.length > 0);

/** The paths of `git status --porcelain=v1 -z`; a rename lists where it came from as well. */
function parseStatus(stdout: string): ReadonlyArray<{ path: string; from: string | null }> {
  const fields = stdout.split("\0");
  const entries: Array<{ path: string; from: string | null }> = [];
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index]!;
    if (field.length < 4) continue;
    const renamed = /[RC]/.test(field.slice(0, 2));
    entries.push({ path: field.slice(3), from: renamed ? (fields[++index] ?? null) : null });
  }
  return entries;
}

// A path that ends in a slash is a repository of its own, which a commit here would not hold.
const isUnsavable = (path: string) =>
  path.endsWith("/") || (SECRET_FILE.test(path) && !SECRET_TEMPLATE.test(path));

const make = Effect.gen(function* () {
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const run = (
    cwd: string,
    args: ReadonlyArray<string>,
    options?: Partial<Omit<GitVcsDriver.ExecuteGitInput, "operation" | "cwd" | "args">>,
  ) => driver.execute({ operation: "CheckoutWork", cwd, args, ...options });
  const read = (cwd: string, args: ReadonlyArray<string>) =>
    run(cwd, ["--no-optional-locks", ...args]).pipe(Effect.map(({ stdout }) => stdout.trim()));
  const succeeds = (cwd: string, args: ReadonlyArray<string>) =>
    run(cwd, args, { allowNonZeroExit: true }).pipe(
      Effect.map(({ exitCode, stdout }) => (Number(exitCode) === 0 ? stdout.trim() : null)),
    );

  const exists = (target: string) =>
    fileSystem.exists(target).pipe(Effect.orElseSucceed(() => false));

  const readStatus = (cwd: string) =>
    run(cwd, [
      "--no-optional-locks",
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
    ]).pipe(Effect.map(({ stdout }) => parseStatus(stdout)));

  // HEAD counts too: commits made while detached are on no branch.
  const countUnpushed = (cwd: string, refs: ReadonlyArray<string>) =>
    read(cwd, ["rev-list", "--count", ...refs, "--not", "--remotes"]).pipe(Effect.map(Number));

  const headExists = (cwd: string) =>
    succeeds(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).pipe(
      Effect.map((sha) => sha !== null),
    );

  const count: CheckoutWork["Service"]["count"] = Effect.fn("CheckoutWork.count")(function* (cwd) {
    if (!(yield* exists(path.join(cwd, ".git")))) return null;
    const [status, remotes, hasHead, stashes] = yield* Effect.all([
      readStatus(cwd),
      read(cwd, ["remote"]),
      headExists(cwd),
      read(cwd, ["stash", "list", "--format=%H"]),
    ]);
    return {
      path: cwd,
      hasRemote: remotes.length > 0,
      changedFiles: status.length,
      unpushedCommits: yield* countUnpushed(cwd, ["--branches", ...(hasHead ? ["HEAD"] : [])]),
      stashes: lines(stashes).length,
    };
  });

  const readUnpushedBranches = Effect.fn("CheckoutWork.readUnpushedBranches")(function* (
    cwd: string,
  ) {
    const names = lines(
      yield* read(cwd, ["for-each-ref", "--format=%(refname:strip=2)", "refs/heads"]),
    );
    const counted = yield* Effect.forEach(
      names,
      (name) =>
        countUnpushed(cwd, [`refs/heads/${name}`]).pipe(
          Effect.map((commits) => ({ name, commits })),
        ),
      { concurrency: 4 },
    );
    return counted.filter(({ commits }) => commits > 0);
  });

  const readDetails: CheckoutWork["Service"]["read"] = Effect.fn("CheckoutWork.read")(function* (
    cwd,
    { fetch },
  ) {
    const remoteReached = fetch
      ? yield* run(cwd, ["fetch", "--all", "--prune", "--no-recurse-submodules"], {
          timeoutMs: FETCH_TIMEOUT_MS,
        }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
      : true;
    const work = yield* count(cwd);
    if (work === null) return null;
    const status = yield* readStatus(cwd);
    const root = yield* fileSystem.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
    const worktrees = yield* driver.listWorktreePaths(cwd);
    const { path: _path, ...counts } = work;
    return {
      ...counts,
      branch: yield* driver.readCurrentBranch(cwd),
      changedPaths: status.map((entry) => entry.path),
      unsavablePaths: status.map((entry) => entry.path).filter(isUnsavable),
      unpushedBranches: yield* readUnpushedBranches(cwd),
      remoteReached,
      linkedCheckouts: worktrees.filter((worktree) => worktree !== cwd && worktree !== root),
    };
  });

  const nestedRepositories: CheckoutWork["Service"]["nestedRepositories"] = Effect.fn(
    "CheckoutWork.nestedRepositories",
  )(function* (folder) {
    const found: string[] = [];
    let level: ReadonlyArray<string> = [folder];
    for (let depth = 0; depth < NESTED_REPOSITORY_DEPTH; depth++) {
      const next: string[] = [];
      for (const directory of level) {
        const names = yield* fileSystem
          .readDirectory(directory)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
        for (const name of names) {
          if (found.length >= MAX_NESTED_REPOSITORIES) return found;
          if (name.startsWith(".") || name === "node_modules") continue;
          const child = path.join(directory, name);
          if (yield* exists(path.join(child, ".git"))) found.push(path.relative(folder, child));
          else next.push(child);
        }
      }
      level = next;
    }
    return found;
  });

  const originUrl: CheckoutWork["Service"]["originUrl"] = (cwd) =>
    succeeds(cwd, ["remote", "get-url", "origin"]);

  const conflictedFiles = (cwd: string) =>
    run(cwd, ["diff", "--name-only", "--diff-filter=U", "-z"]).pipe(
      Effect.map(({ stdout }) => stdout.split("\0").filter((file) => file.length > 0)),
    );

  const operationInProgress = Effect.fn("CheckoutWork.operationInProgress")(function* (
    cwd: string,
  ) {
    for (const marker of ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD"]) {
      const marked = yield* read(cwd, ["rev-parse", "--git-path", marker]);
      if (yield* exists(path.resolve(cwd, marked))) return true;
    }
    return false;
  });

  const save: CheckoutWork["Service"]["save"] = Effect.fn("CheckoutWork.save")(function* (cwd) {
    if ((yield* read(cwd, ["remote"])).length === 0) {
      return yield* new CheckoutNotSavableError({
        detail: "This repository has no remote to push to.",
      });
    }
    const branch = yield* driver.readCurrentBranch(cwd);
    if (branch === null) {
      return yield* new CheckoutNotSavableError({
        detail: "No branch is checked out in this folder. Check one out, then try again.",
      });
    }
    if (yield* operationInProgress(cwd)) {
      return yield* new CheckoutNotSavableError({
        detail: "A merge or rebase is in progress in this folder. Finish it, then try again.",
      });
    }

    const savable = (yield* readStatus(cwd)).filter((entry) => !isUnsavable(entry.path));
    if (savable.length > 0) {
      const stdin = savable
        .flatMap((entry) => (entry.from === null ? [entry.path] : [entry.path, entry.from]))
        .join("\0");
      const paths = ["--pathspec-from-file=-", "--pathspec-file-nul"];
      const literal = { stdin, env: { GIT_LITERAL_PATHSPECS: "1" }, timeoutMs: NETWORK_TIMEOUT_MS };
      yield* run(cwd, ["add", "--all", ...paths], literal);
      // Only these paths, so a secret that was already staged stays out.
      const committed = yield* run(cwd, ["commit", "--only", "-m", COMMIT_MESSAGE, ...paths], {
        ...literal,
        allowNonZeroExit: true,
      });
      if (Number(committed.exitCode) !== 0) {
        const said = lines(`${committed.stdout}\n${committed.stderr}`).slice(-5).join("\n");
        return yield* new CheckoutNotSavableError({ detail: `Git did not commit: ${said}` });
      }
    }
    if (yield* headExists(cwd)) {
      const stamp = DateTime.toEpochMillis(yield* DateTime.now);
      yield* run(cwd, ["update-ref", `refs/t4/before-rebase/${stamp}`, "HEAD"]);
    }

    yield* run(cwd, ["fetch", "--all", "--prune", "--no-recurse-submodules"], {
      timeoutMs: NETWORK_TIMEOUT_MS,
    });
    const upstream = yield* succeeds(cwd, [
      "rev-parse",
      "--abbrev-ref",
      "--symbolic-full-name",
      "@{upstream}",
    ]);
    const behind =
      upstream === null
        ? 0
        : Number(yield* read(cwd, ["rev-list", "--count", "HEAD..@{upstream}"]));
    if (upstream !== null && behind > 0) {
      const rebase = yield* run(cwd, ["rebase", "--autostash", "--rebase-merges", "@{upstream}"], {
        allowNonZeroExit: true,
        env: { GIT_EDITOR: "true" },
        timeoutMs: NETWORK_TIMEOUT_MS,
      });
      if (Number(rebase.exitCode) !== 0) {
        const files = yield* conflictedFiles(cwd);
        if (yield* operationInProgress(cwd)) yield* run(cwd, ["rebase", "--abort"]);
        if (files.length > 0) return yield* new CheckoutConflictError({ branch, upstream, files });
        return yield* new CheckoutNotSavableError({
          detail: `${branch} could not be rebased on ${upstream}: ${rebase.stderr.trim()}`,
        });
      }
    }
    yield* driver.pushCurrentBranch(cwd, null);

    const others = (yield* readUnpushedBranches(cwd)).filter(({ name }) => name !== branch);
    const remote = others.length === 0 ? null : yield* driver.resolvePrimaryRemoteName(cwd);
    for (const { name } of others) {
      const ref = `refs/heads/${name}`;
      const pushed = yield* run(cwd, ["push", remote!, `${ref}:${ref}`], {
        allowNonZeroExit: true,
        pushes: true,
        timeoutMs: NETWORK_TIMEOUT_MS,
      });
      if (Number(pushed.exitCode) === 0) continue;
      if (/\[rejected\]/.test(pushed.stderr)) {
        return yield* new CheckoutConflictError({
          branch: name,
          upstream: `${remote}/${name}`,
          files: [],
        });
      }
      return yield* new CheckoutNotSavableError({
        detail: `${name} could not be pushed: ${pushed.stderr.trim()}`,
      });
    }
  });

  const completeHistory: CheckoutWork["Service"]["completeHistory"] = Effect.fn(
    "CheckoutWork.completeHistory",
  )(function* (cwd) {
    const isShallow = (yield* read(cwd, ["rev-parse", "--is-shallow-repository"])) === "true";
    const options = { timeoutMs: NETWORK_TIMEOUT_MS };
    if (isShallow) yield* run(cwd, ["fetch", "--unshallow", "origin"], options);
    yield* run(
      cwd,
      [
        "fetch",
        "--no-recurse-submodules",
        // A clone made with a filter would keep asking the deleted repository for the rest.
        ...((yield* succeeds(cwd, ["config", "remote.origin.promisor"])) === "true"
          ? ["--refetch", "--no-filter"]
          : []),
        "origin",
        "+refs/heads/*:refs/t4/origin/heads/*",
        "+refs/tags/*:refs/t4/origin/tags/*",
      ],
      options,
    );
  });

  const cloneMirror: CheckoutWork["Service"]["cloneMirror"] = Effect.fn("CheckoutWork.cloneMirror")(
    function* ({ url, parent, name }) {
      yield* run(parent, ["clone", "--mirror", "--", url, name], { timeoutMs: NETWORK_TIMEOUT_MS });
      return path.join(parent, name);
    },
  );

  return CheckoutWork.of({
    count,
    read: readDetails,
    nestedRepositories,
    originUrl,
    save,
    completeHistory,
    cloneMirror,
  });
});

export const layer = Layer.effect(CheckoutWork, make);
