import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { DEFAULT_PROJECTS_ROOT } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { EXTERNAL_ROOT } from "./ProjectCatalog.ts";
import * as ProjectFaviconResolver from "./ProjectFaviconResolver.ts";
import { projectTile } from "./projectTile.ts";

const PICTURES_ROOT = "~/app/t4-desktop/icones";
const PICTURE_EXTENSIONS = [".webp", ".png", ".svg"] as const;

/**
 * T4: the image file of a folder in the catalog's roots, which may not be a project yet, nor even
 * cloned: the picture kept under its name, its own favicon, or a drawn tile. Null elsewhere.
 */
export const catalogProjectIcon = Effect.fn("catalogProjectIcon")(function* (folder: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const target = path.normalize(expandHomePath(folder, home));
  const roots = [DEFAULT_PROJECTS_ROOT, EXTERNAL_ROOT].map((root) => expandHomePath(root, home));
  if (!roots.includes(path.dirname(target))) return null;

  const name = path.basename(target);
  for (const extension of PICTURE_EXTENSIONS) {
    const picture = path.join(expandHomePath(PICTURES_ROOT, home), `${name}${extension}`);
    if (yield* fileSystem.exists(picture).pipe(Effect.orElseSucceed(() => false))) return picture;
  }

  const resolver = yield* ProjectFaviconResolver.ProjectFaviconResolver;
  const favicon = yield* resolver.resolvePath(target).pipe(Effect.orElseSucceed(() => null));
  if (favicon !== null) return favicon;

  const { stateDir } = yield* ServerConfig.ServerConfig;
  const tile = projectTile(name);
  const tilePath = path.join(stateDir, "project-tiles", tile.fileName);
  return yield* fileSystem.makeDirectory(path.dirname(tilePath), { recursive: true }).pipe(
    Effect.andThen(fileSystem.writeFileString(tilePath, tile.svg)),
    Effect.as(tilePath),
    Effect.orElseSucceed(() => null),
  );
});
