package io.orbitd.android.composer

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.navigation.ObjectId
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull

/**
 * The signed-in owner's managed runner as the welcome card shows it: Android's reading of `@orbit/shared`'s `managedRunnerDisplay`
 * (and OrbitKit's `ManagedRunnerLogic`), held by `ManagedRunnerFixtureTest` to `src/shared/src/managed-runner-states.fixture.json`,
 * so the same state is said in the same words on every client. Only the capability and the status are read. Its words are the catalog's
 * `sessions.consoleManaged*`; each name read without a language is their English.
 */
object ManagedRunner {
    const val CONTRACT_VERSION = 1
    private const val MANAGED_RUNNER_UNAVAILABLE = "MANAGED_RUNNER_UNAVAILABLE"
    private const val MODEL_UNAVAILABLE = "MODEL_UNAVAILABLE"

    /** How often the status is read again, in seconds: soon while it moves by itself, rarely otherwise. */
    const val POLL_MOVING_SECONDS = 5
    const val POLL_SETTLED_SECONDS = 30

    fun retry(l10n: OrbitL10n = ENGLISH) = l10n.t(Common.retry)
    val RETRY get() = retry()
    fun ensure(l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.consoleManagedSetUp)
    val ENSURE get() = ensure()
    fun signIn(l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.consoleManagedOpenMachines)
    val SIGN_IN get() = signIn()

    /** What the welcome card says of each kind: its title, and its sentence where the server gives none. */
    private val TITLE = mapOf(
        "setup" to Sessions.consoleManagedSetupTitle,
        "notOffered" to Sessions.consoleManagedNoneTitle,
        "preparing" to Sessions.consoleManagedPreparingTitle,
        "waking" to Sessions.consoleManagedWakingTitle,
        "modelUnavailable" to Sessions.consoleManagedNeedsModelTitle,
        "waitingCapacity" to Sessions.consoleManagedWaitingCapacity,
        "available" to Sessions.consoleManagedReadyTitle,
        "unresponsive" to Sessions.consoleManagedUnresponsiveTitle,
        "stopping" to Sessions.consoleManagedStoppingTitle,
        "sleeping" to Sessions.consoleManagedAsleepTitle,
        "waitingOperator" to Sessions.consoleManagedWaitingOperator,
        "failed" to Sessions.consoleManagedFailedTitle,
        "removing" to Sessions.consoleManagedRemovingTitle,
        "removed" to Sessions.consoleManagedRemovedTitle,
    )
    private val DETAIL = mapOf(
        "setup" to Sessions.consoleManagedSetupDetail,
        "notOffered" to Sessions.consoleManagedNoneDetail,
        "preparing" to Sessions.consoleManagedPreparingDetail,
        "waking" to Sessions.consoleManagedWakingDetail,
        "modelUnavailable" to Sessions.consoleManagedNeedsModelDetail,
        "waitingCapacity" to Sessions.consoleManagedWaitingCapacityDetail,
        "available" to Sessions.consoleManagedReadyDetail,
        "unresponsive" to Sessions.consoleManagedUnresponsiveDetail,
        "stopping" to Sessions.consoleManagedStoppingDetail,
        "sleeping" to Sessions.consoleManagedAsleepDetail,
        "waitingOperator" to Sessions.consoleManagedWaitingOperatorDetail,
        "failed" to Sessions.consoleManagedFailedDetail,
        "removing" to Sessions.consoleManagedRemovingDetail,
        "removed" to Sessions.consoleManagedRemovedDetail,
    )
    /** The kinds that ask for somebody's attention rather than time (the web notice's amber tone). */
    val ATTENTION = setOf("failed", "waitingOperator", "removed", "removing", "notOffered", "modelUnavailable")
    /** Kinds where the runner is up, whatever it still lacks (the welcome card's step 1 is done). */
    val UP = setOf("available", "modelUnavailable")

    private val COMING_BACK = setOf("REQUESTED", "WAITING_CAPACITY", "PROVISIONING", "STARTING", "READY", "DRAINING", "SLEEPING")
    private val SLEEP_STATES = setOf("DRAINING", "SLEEPING")
    private val MOVING = setOf("preparing", "waking", "modelUnavailable", "waitingCapacity", "unresponsive", "stopping", "removing")

    data class Status(
        val contractVersion: Int?,
        val enabled: Boolean,
        val revision: Int,
        val managementState: String,
        val desiredState: String?,
        val runnerId: String?,
        val usable: Boolean,
        val reasonCode: String?,
        val reasonMessage: String?,
        val initialProvider: String?,
        val firstSessionProvider: String?,
        val canEnsure: Boolean,
        val canWake: Boolean,
        val canRetry: Boolean,
        /** The runner runs an older build than the current image's (docs/managed-runner-update-now-design.md); null when current or unknown. */
        val update: ManagedUpdate? = null,
        /** Whether the server's reason says a retry may cure it. */
        val reasonRetryable: Boolean = false,
        /** Its next automatic try, as the server stored it; null when none is scheduled (and from an older server). */
        val nextAttemptAt: String? = null,
        /** `betaHeld.latest`: the newer beta the account's Beta updates holds it back from (docs/runner-beta-updates-design.md); null when
         *  none is held, and from an older server. */
        val betaHeld: String? = null,
        val canSleep: Boolean = false,
    )

    data class Display(
        val kind: String,
        val title: String,
        val detail: String,
        val retry: Boolean,
        val ensure: Boolean,
        val signIn: Boolean,
        val acceptsWork: Boolean,
        val startsNewSession: Boolean,
        val moving: Boolean,
    )

    /** A status and the display it gets. */
    data class Shown(val status: Status, val display: Display)

    /** `GET /auth/capabilities`: managed UI only for this contract, switched on. Anything else, a failed read included, means none. */
    fun offered(capabilities: JsonElement?): Boolean {
        val member = (capabilities as? JsonObject)?.get("managedRunners") as? JsonObject ?: return false
        val enabled = (member["enabled"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
        val version = (member["contractVersion"] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull
        return enabled == true && version == CONTRACT_VERSION
    }

    /** `GET /managed-runner`'s body; null when it isn't one. */
    fun status(body: JsonElement?): Status? {
        val o = body as? JsonObject ?: return null
        val reason = o["reason"] as? JsonObject
        val actions = o["actions"] as? JsonObject
        fun JsonObject.str(name: String) = (this[name] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        fun JsonObject.bool(name: String) = (this[name] as? JsonPrimitive)?.booleanOrNull == true
        return Status(
            contractVersion = (o["contractVersion"] as? JsonPrimitive)?.intOrNull,
            enabled = o.bool("enabled"),
            revision = (o["revision"] as? JsonPrimitive)?.intOrNull ?: 0,
            managementState = o.str("managementState") ?: return null,
            desiredState = o.str("desiredState"),
            runnerId = o.str("runnerId"),
            usable = o.bool("usable"),
            reasonCode = reason?.str("code"),
            reasonMessage = reason?.str("message"),
            initialProvider = o.str("initialProvider"),
            firstSessionProvider = o.str("firstSessionProvider"),
            canEnsure = actions?.bool("canEnsure") == true,
            canWake = actions?.bool("canWake") == true,
            canRetry = actions?.bool("canRetry") == true,
            canSleep = actions?.bool("canSleep") == true,
            update = ManagedRunnerUpdateLogic.update(o),
            reasonRetryable = reason?.bool("retryable") == true,
            nextAttemptAt = o.str("nextAttemptAt"),
            betaHeld = (o["betaHeld"] as? JsonObject)?.str("latest")?.takeIf { it.isNotEmpty() },
        )
    }

    private fun kind(status: Status): String? = when (status.managementState) {
        "NOT_PROVISIONED" -> if (status.canEnsure) "setup" else "notOffered"
        "REQUESTED", "PROVISIONING", "STARTING" -> when {
            status.reasonCode == MODEL_UNAVAILABLE -> "modelUnavailable"
            // No environment to start it in: only an operator fixes that, first start or not.
            status.reasonCode == MANAGED_RUNNER_UNAVAILABLE -> "waitingOperator"
            // `initialProvider` is recorded when the runner becomes READY and kept: starting with one is starting again.
            status.initialProvider != null -> "waking"
            else -> "preparing"
        }
        "WAITING_CAPACITY" -> "waitingCapacity"
        "READY" -> if (status.usable) "available" else "unresponsive"
        "DRAINING" -> "stopping"
        // A wake the server would not perform (no environment, a disabled account) leaves it asleep.
        "SLEEPING" -> if (status.desiredState == "RUNNING" && status.canWake) "waking" else "sleeping"
        "FENCING" -> "waitingOperator"
        "FAILED" -> "failed"
        "DELETING" -> "removing"
        "DELETED" -> "removed"
        else -> null
    }

    /** The display for a status, or null when there is no managed UI for it. */
    fun display(status: Status?, l10n: OrbitL10n = ENGLISH): Display? {
        if (status == null || !status.enabled || status.contractVersion != CONTRACT_VERSION) return null
        val kind = kind(status) ?: return null
        val frozen = status.reasonCode == MANAGED_RUNNER_UNAVAILABLE
        val wakeable = status.managementState !in SLEEP_STATES || status.canWake
        // FAILED with its slow retry scheduled comes back by itself too (managed-runner-demand.ts `slowRetryScheduled`).
        val slowRetry = status.managementState == "FAILED" && !status.nextAttemptAt.isNullOrEmpty() && status.reasonRetryable
        val acceptsWork = !frozen && wakeable && (status.managementState in COMING_BACK || slowRetry)
        return Display(
            kind = kind,
            title = l10n.t(TITLE.getValue(kind)),
            detail = status.reasonMessage?.takeIf { kind != "available" && it.isNotEmpty() } ?: l10n.t(DETAIL.getValue(kind)),
            retry = status.managementState == "FAILED" && status.canRetry,
            ensure = status.managementState == "NOT_PROVISIONED" && status.canEnsure,
            signIn = status.reasonCode == MODEL_UNAVAILABLE && status.runnerId != null,
            acceptsWork = acceptsWork,
            startsNewSession = acceptsWork && firstSessionProvider(status) != null,
            moving = !frozen && kind in MOVING,
        )
    }

    /** What a first session on the managed runner starts on, as the server says. */
    fun firstSessionProvider(status: Status): String? = status.firstSessionProvider ?: status.initialProvider

    // The managed runner as one machine in the machine list (docs/managed-runner-existing-account-entry-design.md), MANAGED_RUNNER_COPY's
    // short, entry, confirm and asleep words and MANAGED_RUNNER_ROW_TONE, held to the fixture by ManagedRunnerFixtureTest.

    /** The row's label per display kind, in place of the heartbeat's Online/Offline: asleep is Asleep, never Offline. */
    private val LABEL = mapOf(
        "setup" to Sessions.consoleManagedSetUp,
        "preparing" to Sessions.consoleManagedPreparing,
        "waking" to Sessions.consoleManagedWaking,
        "modelUnavailable" to Sessions.consoleManagedNeedsModel,
        "waitingCapacity" to Sessions.consoleManagedWaitingCapacity,
        "available" to Sessions.consoleManagedReady,
        "unresponsive" to Sessions.consoleManagedUnresponsive,
        "stopping" to Sessions.consoleManagedStopping,
        "sleeping" to Sessions.consoleManagedAsleep,
        "waitingOperator" to Sessions.consoleManagedWaitingOperator,
        "failed" to Common.statusFailed,
        "removing" to Sessions.consoleManagedRemoving,
        "removed" to Sessions.consoleManagedRemoved,
    )
    val SHORT get() = LABEL.mapValues { ENGLISH.t(it.value) }

    /** How a row marks the state: READY green, PROGRESS a spinner, IDLE grey (asleep is never a fault's colour), ATTENTION orange. */
    enum class Tone { READY, PROGRESS, IDLE, ATTENTION }
    val ROW_TONE = mapOf(
        "setup" to Tone.IDLE, "preparing" to Tone.PROGRESS, "waking" to Tone.PROGRESS, "modelUnavailable" to Tone.ATTENTION,
        "waitingCapacity" to Tone.PROGRESS, "available" to Tone.READY, "unresponsive" to Tone.PROGRESS, "stopping" to Tone.PROGRESS,
        "sleeping" to Tone.IDLE, "waitingOperator" to Tone.ATTENTION, "failed" to Tone.ATTENTION, "removing" to Tone.PROGRESS,
        "removed" to Tone.IDLE,
    )

    /** Machines & models' Managed runner section, for an account with no mapping that the server offers one. */
    object Entry {
        fun title(l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.consoleManagedEntry)
        val TITLE get() = title()
        val ACTION get() = ENSURE
        fun subtitle(l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.consoleManagedEntryDetail)
        val SUBTITLE get() = subtitle()
    }

    /** Asked before Set up on an account that already has a machine or a workspace. */
    object Confirm {
        fun title(l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.consoleManagedConfirm)
        val TITLE get() = title()
        fun body(l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.consoleManagedConfirmBody)
        val BODY get() = body()
        val CANCEL get() = ENGLISH.t(Common.cancel)
        val CONFIRM get() = ENSURE
    }

    /** Sleep is not a fault: sending wakes it, and nothing says it is offline. */
    object Asleep {
        fun row(l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.consoleManagedAsleepRow)
        val ROW get() = row()
        fun composer(l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.consoleManagedAsleepComposer)
        val COMPOSER get() = composer()
    }

    /** The managed runner's home, fixed by its image: a new folder goes here before it has reported (@orbit/shared MANAGED_RUNNER_HOME). */
    const val HOME = "/home/orbit"
    object Setup {
        fun notice(state: String, l10n: OrbitL10n = ENGLISH) =
            l10n.t(if (state == "asleep") Sessions.consoleManagedNoticeAsleep else Sessions.consoleManagedNoticePreparing)
        val NOTICE get() = STATES.associateWith { notice(it) }
        fun folderUnchecked(state: String, l10n: OrbitL10n = ENGLISH) =
            l10n.t(if (state == "asleep") Sessions.consoleManagedFolderAsleep else Sessions.consoleManagedFolderPreparing)
        val FOLDER_UNCHECKED get() = STATES.associateWith { folderUnchecked(it) }
        private val STATES = listOf("preparing", "asleep")
    }

    fun managedSetupState(runnerId: String?, status: Status?): String? {
        val row = row(runnerId, status) ?: return null
        if (!row.acceptsWork || row.kind == "available" || row.kind == "unresponsive" || row.kind == "failed") return null
        return if (!status?.initialProvider.isNullOrEmpty()) "asleep" else "preparing"
    }

    /** A machine row's (or a workspace's runner's) reading of the account's managed runner (`managedRunnerRow`). */
    data class Row(val kind: String, val label: String, val tone: Tone, val detail: String?, val acceptsWork: Boolean, val asleep: Boolean)

    /** Whether [runnerId] is the account's managed runner and how to show it; null when it is not, or there is no managed UI. */
    fun row(runnerId: String?, status: Status?, l10n: OrbitL10n = ENGLISH): Row? {
        // Lists name a runner by its public id or its UUID: the same runner either way.
        if (runnerId.isNullOrEmpty() || status?.runnerId == null || !ObjectId.same(status.runnerId, runnerId)) return null
        val display = display(status) ?: return null
        val kind = display.kind.takeIf { it != "notOffered" } ?: return null
        val tone = ROW_TONE.getValue(kind)
        return Row(
            kind = kind,
            label = l10n.t(LABEL.getValue(kind)),
            // A spinner only while it moves by itself (not while the environment is unavailable).
            tone = if (tone == Tone.PROGRESS && !display.moving) Tone.IDLE else tone,
            detail = if (kind == "sleeping" && display.acceptsWork) Asleep.row(l10n) else null,
            acceptsWork = display.acceptsWork,
            asleep = (kind == "sleeping" || kind == "stopping") && display.acceptsWork,
        )
    }
}

/**
 * The account's managed runner status as the signed-in shell last read it (null without the capability, or before it answers): pages that
 * name a runner — a session's composer, the coordinator's workspace picker — read it here rather than asking the server again, and show
 * that runner by [ManagedRunner.row] (Asleep, Waking up…, never Offline). Other runners are unchanged.
 */
val LocalManagedRunnerStatus = staticCompositionLocalOf<ManagedRunner.Status?> { null }

/**
 * The account's managed runner's id, as the last read of its status said (null with no managed UI): what names that runner Orbit Cloud
 * wherever a machine's name is shown (RunnerPage.displayName), the web's useManagedRunnerId. Snapshot state, so a name read in
 * composition follows it; a failed read leaves it as it was.
 */
object ManagedRunnerIdentity {
    var runnerId by mutableStateOf<String?>(null)
}
