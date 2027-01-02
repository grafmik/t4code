package expo.modules.t3backgroundsync

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3BackgroundSyncModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3BackgroundSync")
    Function("schedule") {
      appContext.reactContext?.let { BackgroundSyncWorker.schedule(it) }
    }
  }
}
