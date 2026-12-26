import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";

export class TrashError extends Schema.TaggedError<TrashError>()("TrashError", {
  path: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `${this.path} could not be moved to the Trash.`;
  }
}

export class Trash extends Context.Service<
  Trash,
  {
    /** Never falls back to deleting: the path stays where it is when this fails. */
    readonly move: (path: string) => Effect.Effect<void, TrashError>;
  }
>()("t3/project/Trash") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const runner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;

  const move = Effect.fn("Trash.move")(function* (path: string) {
    const fail = (cause?: unknown) => new TrashError({ path, cause });
    const command =
      platform === "darwin"
        ? { command: "/usr/bin/trash", args: ["-s", path] }
        : platform === "linux"
          ? { command: "gio", args: ["trash", "--", path] }
          : null;
    if (command === null) return yield* fail("This system has no supported trash command.");
    const { stderr } = yield* runner
      .run({ ...command, timeout: "5 minutes" })
      .pipe(Effect.mapError(fail));
    // The exit code alone does not say the folder left.
    if (yield* fileSystem.exists(path).pipe(Effect.mapError(fail))) return yield* fail(stderr);
  });

  return Trash.of({ move });
});

export const layer = Layer.effect(Trash, make);
