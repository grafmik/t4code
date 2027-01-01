import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

interface AfterPackContext {
  readonly appOutDir: string;
  readonly packager: { readonly appInfo: { readonly productFilename: string } };
}

const prepareServerCompileCache: (context: AfterPackContext) => Promise<void> =
  NodeModule.createRequire(import.meta.url)("./prepare-server-compile-cache.cjs");

// A fixed mtime keeps an unchanged loose asset's ZIP entry byte-identical across builds,
// so the Mac updater can reuse it instead of downloading it again.
// Seconds since the epoch, as `utimes` takes them.
const assetModifiedTime = Date.UTC(2000, 0, 1, 12) / 1000;

class UnpackedAssetsSymlinkError extends Schema.TaggedError<UnpackedAssetsSymlinkError>()(
  "UnpackedAssetsSymlinkError",
  { path: Schema.String },
) {
  override get message() {
    return `Unexpected symlink in unpacked client assets: ${this.path}`;
  }
}

class ServerCompileCacheError extends Schema.TaggedError<ServerCompileCacheError>()(
  "ServerCompileCacheError",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "Preparing the server compile cache failed";
  }
}

const pinUnpackedAssetTimes = Effect.fn("pinUnpackedAssetTimes")(function* (
  context: AfterPackContext,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const assets = path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`,
    "Contents/Resources/app.asar.unpacked/apps/server/dist/client/assets",
  );
  const actual = yield* fs
    .realPath(assets)
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined));
  if (actual === undefined) return;
  const expected = path.join(
    yield* fs.realPath(context.appOutDir),
    path.relative(context.appOutDir, assets),
  );
  // Never follow a staged link out of the build tree.
  if (actual !== expected) return yield* new UnpackedAssetsSymlinkError({ path: assets });
  for (const entry of yield* fs.readDirectoryEntries(actual)) {
    // Directory entries report symlinks as their own type, so `utimes` only touches regular files.
    if (entry.type === "File") {
      yield* fs.utimes(path.join(actual, entry.name), assetModifiedTime, assetModifiedTime);
    }
  }
});

class DockRelayError extends Schema.TaggedError<DockRelayError>()("DockRelayError", {
  exitCode: Schema.Number,
}) {
  override get message() {
    return `Building the Dock tile plug-in failed (clang exit code ${this.exitCode})`;
  }
}

// NSDockTilePlugIn in the app's Info.plist names this bundle. Signing comes after this hook and covers it.
const addDockRelay = Effect.fn("addDockRelay")(function* (context: AfterPackContext) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source = NodeURL.fileURLToPath(new URL("../native/dock-relay", import.meta.url));
  const contents = path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`,
    "Contents/PlugIns/DockRelay.docktileplugin/Contents",
  );
  yield* fs.makeDirectory(path.join(contents, "MacOS"), { recursive: true });
  yield* fs.copyFile(path.join(source, "Info.plist"), path.join(contents, "Info.plist"));
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const exitCode = yield* spawner.exitCode(
    ChildProcess.make(
      "xcrun",
      [
        "clang",
        "-O2",
        "-Wall",
        "-fobjc-arc",
        "-bundle",
        "-mmacosx-version-min=13.0",
        "-arch",
        "arm64",
        "-arch",
        "x86_64",
        "-framework",
        "Cocoa",
        "-o",
        path.join(contents, "MacOS/DockRelay"),
        path.join(source, "DockRelay.m"),
      ],
      { stdout: "inherit", stderr: "inherit" },
    ),
  );
  if (exitCode !== 0) return yield* new DockRelayError({ exitCode });
});

const afterPackEffect = Effect.fn("macosAfterPack")(function* (context: AfterPackContext) {
  yield* pinUnpackedAssetTimes(context);
  yield* addDockRelay(context);
  yield* Effect.tryPromise({
    try: () => prepareServerCompileCache(context),
    catch: (cause) => new ServerCompileCacheError({ cause }),
  });
});

export default function afterPack(context: AfterPackContext): Promise<void> {
  return afterPackEffect(context).pipe(Effect.provide(NodeServices.layer), Effect.runPromise);
}
