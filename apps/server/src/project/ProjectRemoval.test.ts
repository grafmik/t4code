import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProjectRemovalInput } from "@t3tools/contracts/projectCatalog";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as FolderAgents from "./FolderAgents.ts";
import * as ProjectCatalog from "./ProjectCatalog.ts";
import * as ProjectRemoval from "./ProjectRemoval.ts";
import * as Trash from "./Trash.ts";

const layerGit = GitVcsDriver.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-project-removal-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Effect.flatMap(GitVcsDriver.GitVcsDriver, (driver) =>
    driver.execute({ operation: "ProjectRemoval.test", cwd, args }),
  ).pipe(Effect.map(({ stdout }) => stdout.trim()));

/** A bare remote with one commit on `main`, and two clones of it: ours and someone else's. */
const setup = Effect.fn("setup")(function* (options: { readonly owned: boolean }) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-project-removal-" }),
  );
  const remote = path.join(home, "remote.git");
  const folder = path.join(home, "git", "repo");
  const theirs = path.join(home, "theirs");
  const bin = path.join(home, "trash");
  yield* fileSystem.makeDirectory(bin);
  yield* git(home, "init", "--bare", "--initial-branch=main", remote);
  const write = (root: string, file: string, text: string) =>
    fileSystem.writeFileString(path.join(root, file), text);
  const commit = Effect.fn("commit")(function* (root: string, file: string, text: string) {
    yield* write(root, file, text);
    yield* git(root, "add", file);
    yield* git(root, "commit", "-m", `${file}: ${text}`);
  });
  for (const root of [theirs, folder]) {
    yield* git(home, "clone", remote, root);
    yield* git(root, "config", "user.name", "Test");
    yield* git(root, "config", "user.email", "test@example.com");
    if (root === theirs) {
      yield* commit(root, "shared.txt", "start");
      yield* git(root, "push", "origin", "HEAD:main");
    }
  }

  const events: string[] = [];
  const state = { trashWorks: true };
  const layer = ProjectRemoval.layer.pipe(
    Layer.provide([
      Layer.succeed(ProjectCatalog.ProjectCatalog, {
        folders: Effect.succeed({
          ownRoot: path.join(home, "git"),
          externalRoot: path.join(home, "app"),
          folders: [{ name: "repo", path: folder, activeAt: null }],
        }),
        repositories: Effect.succeed({
          repositories: options.owned
            ? [
                {
                  provider: SourceControlProviderKind.make("github"),
                  nameWithOwner: "me/repo",
                  url: remote,
                  sshUrl: remote,
                  visibility: "private" as const,
                  description: null,
                  pushedAt: null,
                },
              ]
            : [],
        }),
      }),
      Layer.succeed(Trash.Trash, {
        move: (target) =>
          state.trashWorks
            ? fileSystem.rename(target, path.join(bin, path.basename(target))).pipe(
                Effect.tap(() => Effect.sync(() => events.push("trash"))),
                Effect.mapError((cause) => new Trash.TrashError({ path: target, cause })),
              )
            : Effect.fail(new Trash.TrashError({ path: target })),
      }),
      Layer.succeed(
        SourceControlBuiltInDrivers.SourceControlDrivers,
        SourceControlBuiltInDrivers.fromInstances([
          {
            sourceControl: { kind: "github" },
            deleteOwnRepository: {
              isPermitted: () => Effect.succeed(true),
              run: (_host: string, name: string) =>
                Effect.sync(() => void events.push(`delete ${name}`)),
            },
          } as never,
        ]),
      ),
      Layer.succeed(FolderAgents.FolderAgents, {
        busyThreads: () => Effect.succeed([]),
        stop: () => Effect.void,
        resolveConflict: (_folder, conflict) =>
          Effect.sync(() => {
            events.push(`resolve ${conflict.branch} on ${conflict.upstream}`);
            return { projectId: ProjectId.make("project"), threadId: ThreadId.make("resolver") };
          }),
        archiveProjects: () => Effect.sync(() => void events.push("archive")),
      }),
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-project-removal-" }),
    ]),
  );
  const remove = (input: Omit<ProjectRemovalInput, "target" | "stopThreads">) =>
    Effect.flatMap(ProjectRemoval.ProjectRemoval, (service) =>
      service.remove({ ...input, target: { path: folder }, stopThreads: false }),
    ).pipe(Effect.provide(layer));
  const trashed = path.join(bin, "repo");
  return {
    remote,
    folder,
    theirs,
    trashed,
    events,
    state,
    write,
    commit,
    remove,
    fileSystem,
    path,
  };
});

it.layer(layerGit)("ProjectRemoval", (it) => {
  it.effect("saves on the branch checked out, over what the remote gained, before trashing", () =>
    Effect.gen(function* () {
      const t = yield* setup({ owned: true });
      yield* t.commit(t.theirs, "theirs.txt", "remote work");
      yield* git(t.theirs, "push", "origin", "HEAD:main");
      yield* git(t.folder, "checkout", "-b", "side");
      yield* t.commit(t.folder, "side.txt", "side work");
      yield* git(t.folder, "checkout", "main");
      yield* t.commit(t.folder, "mine.txt", "committed");
      yield* t.write(t.folder, "shared.txt", "edited");
      yield* t.write(t.folder, "new [1].txt", "untracked");
      yield* t.write(t.folder, ".env", "TOKEN=secret");
      yield* git(t.folder, "add", ".env");

      const result = yield* t.remove({ everywhere: false, work: "save" });

      assert.deepStrictEqual(result, { status: "removed" });
      assert.deepStrictEqual(
        (yield* git(t.remote, "--git-dir=.", "ls-tree", "--name-only", "main")).split("\n").sort(),
        ["mine.txt", "new [1].txt", "shared.txt", "theirs.txt"],
      );
      assert.equal(yield* git(t.remote, "--git-dir=.", "show", "main:shared.txt"), "edited");
      assert.equal(
        yield* git(t.remote, "--git-dir=.", "rev-list", "--merges", "--count", "main"),
        "0",
      );
      assert.equal(yield* git(t.remote, "--git-dir=.", "show", "side:side.txt"), "side work");
      assert.equal(
        yield* git(
          t.remote,
          "--git-dir=.",
          "for-each-ref",
          "--format=%(refname:short)",
          "refs/heads",
        ),
        "main\nside",
      );
      assert.isFalse(yield* t.fileSystem.exists(t.folder));
      assert.isTrue(yield* t.fileSystem.exists(t.path.join(t.trashed, ".env")));
      assert.deepStrictEqual(t.events, ["trash"]);
    }),
  );

  it.effect("leaves a conflicting folder as it was and gives it to an agent", () =>
    Effect.gen(function* () {
      const t = yield* setup({ owned: true });
      yield* t.commit(t.theirs, "shared.txt", "theirs");
      yield* git(t.theirs, "push", "origin", "HEAD:main");
      yield* t.commit(t.folder, "shared.txt", "mine");
      const head = yield* git(t.folder, "rev-parse", "HEAD");

      const result = yield* t.remove({ everywhere: false, work: "save" });

      assert.equal(result.status, "resolving");
      assert.deepStrictEqual(t.events, ["resolve main on origin/main"]);
      assert.equal(yield* git(t.folder, "rev-parse", "HEAD"), head);
      assert.equal(yield* git(t.folder, "status", "--porcelain"), "");
      assert.equal(yield* git(t.folder, "symbolic-ref", "--short", "HEAD"), "main");
      assert.equal(yield* git(t.remote, "--git-dir=.", "show", "main:shared.txt"), "theirs");
    }),
  );

  it.effect("refuses work the person was not told about", () =>
    Effect.gen(function* () {
      const t = yield* setup({ owned: true });
      yield* git(t.folder, "checkout", "-b", "side");
      yield* t.commit(t.folder, "side.txt", "side work");
      yield* git(t.folder, "checkout", "main");

      const error = yield* t.remove({ everywhere: true, work: "none" }).pipe(Effect.flip);

      assert.equal(error.reason, "changed");
      assert.deepStrictEqual(t.events, []);
    }),
  );

  it.effect("deletes the repository last, once the Trash holds every branch of it", () =>
    Effect.gen(function* () {
      const t = yield* setup({ owned: true });
      yield* git(t.theirs, "checkout", "-b", "remote-only");
      yield* t.commit(t.theirs, "remote-only.txt", "never fetched");
      yield* git(t.theirs, "push", "origin", "remote-only");

      t.state.trashWorks = false;
      const error = yield* t.remove({ everywhere: true, work: "trash" }).pipe(Effect.flip);
      assert.equal(error.reason, "trash-failed");
      assert.deepStrictEqual(t.events, []);

      t.state.trashWorks = true;
      yield* t.remove({ everywhere: true, work: "trash" });
      assert.deepStrictEqual(t.events, ["trash", "delete me/repo", "archive"]);
      assert.equal(
        yield* git(t.trashed, "show", "refs/t4/origin/heads/remote-only:remote-only.txt"),
        "never fetched",
      );
    }),
  );

  it.effect("never deletes the repository of another account", () =>
    Effect.gen(function* () {
      const t = yield* setup({ owned: false });

      const error = yield* t.remove({ everywhere: true, work: "trash" }).pipe(Effect.flip);

      assert.equal(error.reason, "not-permitted");
      assert.deepStrictEqual(t.events, []);
    }),
  );
});
