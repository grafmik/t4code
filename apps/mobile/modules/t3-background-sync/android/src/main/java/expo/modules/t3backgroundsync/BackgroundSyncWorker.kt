package expo.modules.t3backgroundsync

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Wakes JS for a few seconds so it catches up with its hosts while the app is closed. Android
 * freezes a backgrounded app and closes its sockets, so without this nothing arrives until the
 * user comes back. JS timers run only while a headless task does.
 */
class BackgroundSyncWorker(context: Context, parameters: WorkerParameters) :
  CoroutineWorker(context, parameters) {

  override suspend fun doWork(): Result {
    val host = (applicationContext as? ReactApplication)?.reactHost ?: return Result.success()
    withContext(Dispatchers.Main) {
      if (host.lifecycleState == LifecycleState.RESUMED) return@withContext
      val startedHere = host.currentReactContext == null
      withTimeoutOrNull(ROUND_LIMIT_MS) { runTask(reactContext(host)) }
      // An instance that never had a screen would hide the next launch's intent from JS.
      if (startedHere && host.lifecycleState == LifecycleState.BEFORE_CREATE) {
        host.destroy("Background sync finished", null)
      }
    }
    return Result.success()
  }

  private suspend fun reactContext(host: ReactHost): ReactContext =
    host.currentReactContext ?: suspendCancellableCoroutine { continuation ->
      val listener = object : ReactInstanceEventListener {
        override fun onReactContextInitialized(context: ReactContext) {
          host.removeReactInstanceEventListener(this)
          if (continuation.isActive) continuation.resume(context)
        }
      }
      continuation.invokeOnCancellation { host.removeReactInstanceEventListener(listener) }
      host.addReactInstanceEventListener(listener)
      host.start()
    }

  private suspend fun runTask(context: ReactContext) {
    val tasks = HeadlessJsTaskContext.getInstance(context)
    var started: Int? = null
    var listener: HeadlessJsTaskEventListener? = null
    try {
      suspendCancellableCoroutine { continuation ->
        listener = object : HeadlessJsTaskEventListener {
          override fun onHeadlessJsTaskStart(taskId: Int) = Unit

          override fun onHeadlessJsTaskFinish(taskId: Int) {
            if (taskId == started && continuation.isActive) continuation.resume(Unit)
          }
        }.also(tasks::addTaskEventListener)
        // Allowed in the foreground because the user can open the app at any moment; JS checks.
        started = tasks.startTask(
          HeadlessJsTaskConfig(TASK, Arguments.createMap(), ROUND_LIMIT_MS, true)
        )
      }
    } finally {
      listener?.let(tasks::removeTaskEventListener)
      started?.takeIf(tasks::isTaskRunning)?.let(tasks::finishTask)
    }
  }

  companion object {
    /** Matches the name `index.ts` registers. */
    private const val TASK = "T3BackgroundSync"
    private const val WORK = "t3-background-sync"
    private const val ROUND_LIMIT_MS = 60_000L

    /** Android runs periodic work at most this often. */
    private const val INTERVAL_MINUTES = 15L

    fun schedule(context: Context) {
      val request = PeriodicWorkRequestBuilder<BackgroundSyncWorker>(
        INTERVAL_MINUTES,
        TimeUnit.MINUTES
      )
        .setInitialDelay(INTERVAL_MINUTES, TimeUnit.MINUTES)
        .setConstraints(
          Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        )
        .build()
      WorkManager.getInstance(context)
        .enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.UPDATE, request)
    }
  }
}
