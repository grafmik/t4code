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
});
const folder = (path: string) => ({
  name: path.split("/").at(-1)!,
  path,
  activeAt: null,
});

it("offers a repository once, and clones it only where nothing of it is on disk", () => {
  const view = buildProjectCatalogView({
    folders: {
      ownRoot: "/home/me/git",
      externalRoot: "/home/me/app",
      folders: ["git/open", "git/Local", "app/tool"].map((path) => folder(`/home/me/${path}`)),
    },
    repositories: ["open", "local", "remote", "gone"].map(repository),
    projectRoots: ["/home/me/git/open", "/home/me/git/gone"],
  });

  expect(view.folders.map(({ name }) => name)).toEqual(["Local", "tool"]);
  expect(view.repositories.map(({ clone }) => clone.destinationPath)).toEqual([
    "/home/me/git/remote",
  ]);
  expect(view.restoreOf("/home/me/git/gone")?.nameWithOwner).toBe("me/gone");
  expect(view.restoreOf("/home/me/git/open")).toBeNull();
  expect(view.restoreOf("/elsewhere/gone")).toBeNull();

  expect(view.resolveRepository("me/local")).toMatchObject({ folder: { name: "Local" } });
  expect(view.resolveRepository("someone/tool")).toMatchObject({ folder: { name: "tool" } });
  expect(view.resolveRepository("https://github.com/me/unlisted")).toMatchObject({
    clone: { destinationPath: "/home/me/git/unlisted" },
  });
  expect(view.resolveRepository("someone/open")).toMatchObject({
    clone: { destinationPath: "/home/me/app/open" },
  });
  expect(view.resolveRepository("just a name")).toBeNull();
});
