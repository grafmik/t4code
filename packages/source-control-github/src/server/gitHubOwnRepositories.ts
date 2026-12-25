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
