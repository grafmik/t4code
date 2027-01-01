import { useAtomValue } from "@effect/atom-react";
import { compactBeforeSendTokens } from "@t3tools/client-runtime/state/context-window";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Atom from "effect/reactivity/Atom";

import { keepFullHistoryAtom } from "../../state/composerDrafts.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentThreadDetails } from "../../state/threads.ts";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";

const NO_THREAD = Atom.make(null);

type Thread = NonNullable<
  ReturnType<typeof environmentThreadDetails.threadAtom> extends Atom.Atom<infer Value>
    ? Value
    : never
>;

interface CompactionInputs {
  readonly selection: ModelSelection | null;
  readonly config: Pick<ServerConfig, "providers" | "settings"> | null;
  /** No run, queued message or compaction is under way. */
  readonly idle: boolean;
}

function tokensFor(
  thread: Thread | null,
  inputs: CompactionInputs,
  text: string,
  now: string,
): number | null {
  if (thread === null || inputs.selection === null || inputs.config === null) return null;
  return compactBeforeSendTokens({
    projection: thread.projection,
    visibleTurnItems: thread.projection.visibleTurnItems,
    selection: inputs.selection,
    providers: inputs.config.providers,
    settings: inputs.config.settings,
    text,
    threadIdle: inputs.idle,
    now,
  });
}

/**
 * apps/mobile's compact-before-send: the history tokens a plain send into this idle thread
 * compacts first (web's "When you return"), or null when it sends as is, and whether the user
 * chose to keep the full history this time.
 */
export function useCompactBeforeSend(
  threadRef: ScopedThreadRef,
  composerKey: string,
  inputs: CompactionInputs & { readonly enabled: boolean },
) {
  const nowMs = useNowMinuteMs();
  // A selector, so a streaming thread re-renders the composer only when the count changes.
  const tokens = useAtomValue(
    inputs.enabled ? environmentThreadDetails.threadAtom(threadRef) : NO_THREAD,
    (thread) =>
      inputs.enabled ? tokensFor(thread, inputs, "", new Date(nowMs).toISOString()) : null,
  );
  const keepFullHistory = useAtomValue(keepFullHistoryAtom(composerKey));
  return {
    tokens,
    keepFullHistory,
    /** The opt-out as it stands now; the composer stays up during uploads, so it can change. */
    readKeepFullHistory: (): boolean => appAtomRegistry.get(keepFullHistoryAtom(composerKey)),
    /** Whether sending `text` now compacts first; checked at the exact send time. */
    compactsOnSend: (text: string, keepFullHistory: boolean): boolean =>
      tokens !== null &&
      !keepFullHistory &&
      tokensFor(
        appAtomRegistry.get(environmentThreadDetails.threadAtom(threadRef)),
        inputs,
        text,
        new Date().toISOString(),
      ) !== null,
  };
}
