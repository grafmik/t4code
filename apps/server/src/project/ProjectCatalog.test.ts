import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as ProjectCatalog from "./ProjectCatalog.ts";

it.effect("lists each real folder of both roots once", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-project-catalog-" });
    const own = path.join(home, "git");
    yield* fileSystem.makeDirectory(path.join(own, "mine"), { recursive: true });
    yield* fileSystem.makeDirectory(path.join(own, ".hidden"));
    yield* fileSystem.writeFileString(path.join(own, "notes.txt"), "");
    yield* fileSystem.makeDirectory(path.join(home, "app", "theirs"), { recursive: true });
    yield* fileSystem.symlink(path.join(own, "mine"), path.join(home, "app", "linked"));

    const layer = ProjectCatalog.layer.pipe(
      Layer.provide(ServerSettings.layerTest({ addProjectBaseDirectory: "~/git" })),
      Layer.provide(
        Layer.succeed(
          SourceControlBuiltInDrivers.SourceControlDrivers,
          SourceControlBuiltInDrivers.fromInstances([]),
        ),
      ),
    );
    const listed = yield* ProjectCatalog.ProjectCatalog.pipe(
      Effect.flatMap((catalog) => catalog.folders),
      Effect.provide(layer),
      Effect.provideService(HostProcess.HomeDirectory, home),
    );

    assert.equal(listed.ownRoot, own);
    assert.deepStrictEqual(
      listed.folders.map(({ name }) => name),
      ["mine", "theirs"],
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
