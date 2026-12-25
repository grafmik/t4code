import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { expect, it } from "vite-plus/test";

import { buildProjectCatalogView } from "./projectCatalog.ts";

const repository = (name: string) => ({
  provider: SourceControlProviderKind.make("github"),
  nameWithOwner: `me/${name}`,
  url: `https://github.com/me/${name}`,
  sshUrl: `git@github.com:me/${name}.git`,
  visibility: "private" as const,
  description: null,
  pushedAt: null,
  repositoryKey: `github.com/me/${name}`,
});
const folder = (path: string, repositoryKey: string | null = null) => ({
  name: path.split("/").at(-1)!,
  path,
  repositoryKey,
  activeAt: null,
});

it("offers a repository once, and clones it only where nothing of it is on disk", () => {
  const view = buildProjectCatalogView({
    folders: {
      ownRoot: "/home/me/git",
      externalRoot: "/home/me/app",
      folders: [
        folder("/home/me/git/open"),
        folder("/home/me/git/renamed", "github.com/me/original"),
      ],
    },
    repositories: ["original", "remote", "gone"].map(repository),
    projectRoots: ["/home/me/git/open", "/home/me/git/gone"],
  });

  expect(view.folders.map(({ name }) => name)).toEqual(["renamed"]);
  expect(view.repositories.map(({ clone }) => clone.destinationPath)).toEqual([
    "/home/me/git/remote",
  ]);
  expect(view.restoreOf("/home/me/git/gone")?.nameWithOwner).toBe("me/gone");
  expect(view.restoreOf("/home/me/git/open")).toBeNull();
  expect(view.restoreOf("/elsewhere/gone")).toBeNull();

  expect(view.resolveRepository("me/original")).toMatchObject({
    kind: "folder",
    folder: { name: "renamed" },
  });
  expect(view.resolveRepository("https://github.com/me/unlisted")).toMatchObject({
    clone: { destinationPath: "/home/me/git/unlisted" },
  });
  expect(view.resolveRepository("someone/tool")).toMatchObject({
    clone: { destinationPath: "/home/me/app/tool" },
  });
  expect(view.resolveRepository("just a name")).toBeNull();
});
