package io.orbitd.android.core.schedule

import io.orbitd.android.core.i18n.generated.Projects

/** The web run card's words, as catalog keys, pinned to runStatusCopy in contracts/schedule.contract.json. */
object ScheduleRunStatusCopy {
    const val strip = Projects.scheduleRunStatusStrip

    object DidntRun {
        const val title = Projects.scheduleRunStatusDidntRunTitle
        const val notPickedUp = Projects.scheduleRunStatusDidntRunNotPickedUp
        const val notPickedUpOnce = Projects.scheduleRunStatusDidntRunNotPickedUpOnce
        const val full = Projects.scheduleRunStatusDidntRunFull
        const val engineFailed = Projects.scheduleRunStatusDidntRunEngineFailed
        const val engineFailedOnce = Projects.scheduleRunStatusDidntRunEngineFailedOnce
        const val quota = Projects.scheduleRunStatusDidntRunQuota
        const val cancelled = Projects.scheduleRunStatusDidntRunCancelled
        const val nothingChanged = Projects.scheduleRunStatusDidntRunNothingChanged
        const val gaveUp = Projects.scheduleRunStatusDidntRunGaveUp
        const val nextRun = Projects.scheduleRunStatusDidntRunNextRun
    }

    object Queued {
        const val title = Projects.scheduleRunStatusQueuedTitle
        const val waited = Projects.scheduleRunStatusQueuedWaited
        const val givesUp = Projects.scheduleRunStatusQueuedGivesUp
        const val deadline = Projects.scheduleRunStatusQueuedDeadline
    }

    object StartedOn {
        const val title = Projects.scheduleRunStatusStartedOnTitle
        const val body = Projects.scheduleRunStatusStartedOnBody
        const val engineExited = Projects.scheduleRunStatusStartedOnEngineExited
        const val notPickedUp = Projects.scheduleRunStatusStartedOnNotPickedUp
    }

    object Actions {
        const val runNow = Projects.scheduleRunStatusActionsRunNow
        const val openSchedule = Projects.scheduleRunStatusActionsOpenSchedule
        const val cancelRun = Projects.scheduleRunStatusActionsCancelRun
        const val openRun = Projects.scheduleRunStatusActionsOpenRun
    }

    internal val contract = mapOf(
        "strip" to strip,
        "didntRun.title" to DidntRun.title,
        "didntRun.notPickedUp" to DidntRun.notPickedUp,
        "didntRun.notPickedUpOnce" to DidntRun.notPickedUpOnce,
        "didntRun.full" to DidntRun.full,
        "didntRun.engineFailed" to DidntRun.engineFailed,
        "didntRun.engineFailedOnce" to DidntRun.engineFailedOnce,
        "didntRun.quota" to DidntRun.quota,
        "didntRun.cancelled" to DidntRun.cancelled,
        "didntRun.nothingChanged" to DidntRun.nothingChanged,
        "didntRun.gaveUp" to DidntRun.gaveUp,
        "didntRun.nextRun" to DidntRun.nextRun,
        "queued.title" to Queued.title,
        "queued.waited" to Queued.waited,
        "queued.givesUp" to Queued.givesUp,
        "queued.deadline" to Queued.deadline,
        "startedOn.title" to StartedOn.title,
        "startedOn.body" to StartedOn.body,
        "startedOn.engineExited" to StartedOn.engineExited,
        "startedOn.notPickedUp" to StartedOn.notPickedUp,
        "actions.runNow" to Actions.runNow,
        "actions.openSchedule" to Actions.openSchedule,
        "actions.cancelRun" to Actions.cancelRun,
        "actions.openRun" to Actions.openRun,
    )
}
