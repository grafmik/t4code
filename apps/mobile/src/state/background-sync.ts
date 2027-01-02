import { requireOptionalNativeModule } from "expo";
import { AppState, Platform } from "react-native";

import { announceBackgroundRound } from "../connection/app-state-wakeups";
import { appAtomRegistry } from "./atom-registry";
import { foregroundReturnsAtom, idleThreadPagesSaved, threadRowsCatchingUpAtom } from "./threads";

// A host that stays down must not keep the device awake. The native worker stops at 60 seconds.
const CATCH_UP_LIMIT_MS = 30_000;
// The row cache is written 500 ms after the rows arrive, and finished threads start their page
// saves in the same update.
const CACHE_WRITE_MS = 2_000;
const PAGE_SAVES_LIMIT_MS = 15_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function rowsCaughtUp(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const unsubscribe = appAtomRegistry.subscribe(
    threadRowsCatchingUpAtom,
    (catchingUp) => {
      if (!catchingUp) resolve();
    },
    { immediate: true },
  );
  return Promise.race([promise, sleep(CATCH_UP_LIMIT_MS)]).finally(unsubscribe);
}

/**
 * One background round: reconnects to every host, takes the rows it missed, and saves them with
 * the latest page of each thread that finished. Android runs it while the app is closed.
 */
export async function runBackgroundSync(): Promise<void> {
  if (AppState.currentState === "active") return;
  // Rows that read live belong to sockets the freeze may have killed, until they answer again.
  appAtomRegistry.update(foregroundReturnsAtom, (count) => count + 1);
  announceBackgroundRound();
  await rowsCaughtUp();
  await sleep(CACHE_WRITE_MS);
  await Promise.race([idleThreadPagesSaved(), sleep(PAGE_SAVES_LIMIT_MS)]);
}

/** Asks Android to run the rounds. iOS has no counterpart here. */
export function installBackgroundSync(): () => void {
  if (Platform.OS === "android") {
    requireOptionalNativeModule<{ schedule(): void }>("T3BackgroundSync")?.schedule();
  }
  return () => {};
}
