import type { SourceControlOwnRepository } from "@t3tools/contracts/projectCatalog";
import { SourceControlProviderError } from "@t3tools/contracts/sourceControl";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { definition } from "../shared/definition.ts";
import * as GitHubRest from "./GitHubRest.ts";

const PAGE_SIZE = 100;
// GitHub answers newest first, so an account past this only misses its stalest repositories.
const MAX_PAGES = 10;

const decodePage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        full_name: Schema.String,
        html_url: Schema.String,
        ssh_url: Schema.String,
        private: Schema.Boolean,
        description: Schema.NullOr(Schema.String),
        pushed_at: Schema.NullOr(Schema.String),
      }),
    ),
  ),
);

export const makeListOwnRepositories = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  return Effect.fn("GitHubDriver.listOwnRepositories")(
    function* (host: string) {
      const repositories: Array<SourceControlOwnRepository> = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const response = yield* api.rest({
          host,
          operation: "listOwnRepositories",
          path: `user/repos?affiliation=owner&sort=pushed&per_page=${PAGE_SIZE}&page=${page}`,
          allowReserve: true,
        });
        const entries = yield* decodePage(response.body);
        for (const entry of entries) {
          repositories.push({
            provider: definition.kind,
            nameWithOwner: entry.full_name,
            url: entry.html_url,
            sshUrl: entry.ssh_url,
            visibility: entry.private ? "private" : "public",
            description: entry.description,
            pushedAt: entry.pushed_at,
          });
        }
        if (entries.length < PAGE_SIZE) break;
      }
      return repositories;
    },
    Effect.mapError(
      (cause) =>
        new SourceControlProviderError({
          provider: definition.kind,
          operation: "listOwnRepositories",
          cwd: "",
          detail: "GitHub did not list the account's repositories.",
          cause,
        }),
    ),
  );
});

export const makeDeleteOwnRepository = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  const failure = (detail: string) => (cause: unknown) =>
    new SourceControlProviderError({
      provider: definition.kind,
      operation: "deleteOwnRepository",
      cwd: "",
      detail,
      cause,
    });
  return {
    isPermitted: Effect.fn("GitHubDriver.deleteOwnRepository.isPermitted")(
      function* (host: string) {
        const { headers } = yield* api.rest({
          host,
          operation: "deleteOwnRepository.scopes",
          path: "user",
          allowReserve: true,
        });
        // Only classic tokens, as `gh` holds, list their scopes.
        const scopes = headers["x-oauth-scopes"];
        return !scopes || scopes.split(",").some((scope) => scope.trim() === "delete_repo");
      },
      Effect.mapError(failure("GitHub did not say whether this sign-in may delete repositories.")),
    ),
    run: Effect.fn("GitHubDriver.deleteOwnRepository.run")(
      function* (host: string, nameWithOwner: string) {
        const segments = nameWithOwner.split("/");
        yield* api.rest({
          host,
          operation: "deleteOwnRepository",
          method: "DELETE",
          path: `repos/${segments.map(encodeURIComponent).join("/")}`,
          allowReserve: true,
        });
      },
      Effect.mapError(failure("GitHub did not delete the repository.")),
    ),
  };
});
