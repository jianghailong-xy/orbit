package io.orbitd.android.directory

/**
 * A session its Cloud Runner's memory holds (queuedReason `runner_memory_low`): the runner claims nothing while less than one more
 * turn's memory is free. Said as the queue word ([queueWord]) in the queue's own colour. The word is web `runnerSlots.ts`'s
 * (`MEMORY_LOW_TITLE`), and Apple `QueuedMemoryLow.title`.
 */
internal object QueuedMemoryLow {
    const val REASON = "runner_memory_low"
    const val TITLE = "Runner low on memory"
}
