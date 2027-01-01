package io.orbitd.android.core.drive

import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Drive
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

// The Drive chat (project "Drive chat: manage files by talking to an agent", board docs/mocks/drive-chat/02-native.html frames 9–12):
// a chat docked on Drive, an ordinary session opened by `POST /api/drive/chats` (apiserver drive/drive-chat.ts), with the change
// groups and overwrite questions it leaves (drive/drive-chat-changes.ts). The twin of @orbit/shared driveChat.ts and the web's
// lib/driveChat.ts and lib/driveChanges.ts: the same words, the same reading rules.

/** The workspace a Drive chat runs in, as the list names it. */
@Serializable
data class DriveChatWorkspace(val id: String, val name: String, val runner: String? = null, val online: Boolean = false)

/** One Drive chat, as `GET /api/drive/chats` lists it. */
@Serializable
data class DriveChatRow(
    val sessionId: String,
    val title: String = "",
    val status: String = "",
    /** Not ended and not in Trash: it takes messages. */
    val open: Boolean = true,
    /** In the session list's Completed. */
    val completed: Boolean = false,
    /** A turn of it is queued or running. */
    val working: Boolean = false,
    /** Its approvals and questions waiting on the owner. */
    val needsYou: Int = 0,
    val workspaceId: String? = null,
    val createdAt: String = "",
    val updatedAt: String = "",
    val lastActiveAt: String = "",
)

@Serializable
data class DriveChatFabCounts(val needsYou: Int = 0, val working: Boolean = false)

/** What a new chat starts on (the composer's defaults), as the server computes it from the Orbit Cloud runner; always a Claude Code seed. */
@Serializable
data class DriveChatSeed(
    val engine: String? = null,
    val provider: String = "claude",
    val providerBuiltin: Boolean = true,
    val model: String? = null,
    val effort: String? = null,
)

/** Why a new chat cannot start: the 409's code and the server's own words. */
@Serializable
data class DriveChatCloudReason(val code: String = "", val message: String = "")

/**
 * The owner's Orbit Cloud runner as the Drive chat reads it (`cloud` of `GET /api/drive/chats`, always present): [state] is `READY`, `ASLEEP`,
 * `UPDATING`, `NO_MODEL`, `NOT_PROVISIONED`, `FAILED`, `UNAVAILABLE` or `OFF`. Every Drive chat runs there, so there is nothing to pick.
 */
@Serializable
data class DriveChatCloud(
    val state: String = "READY",
    val runner: String? = null,
    val online: Boolean = false,
    val runnerId: String? = null,
    val reason: DriveChatCloudReason? = null,
    val seed: DriveChatSeed? = null,
    val teamShared: Boolean = false,
    val canEnsureOwnMachine: Boolean = false,
)

/** `GET /api/drive/chats`. */
@Serializable
data class DriveChatList(
    /** The hidden Drive-chat workspace once the first chat made it, else null. Nothing draws it. */
    val workspace: DriveChatWorkspace? = null,
    /** Kept by the server for one release; not read. */
    val workspaceFrom: String? = null,
    /** Whether a new chat can start on Orbit Cloud, and why not. */
    val cloud: DriveChatCloud = DriveChatCloud(),
    val fab: DriveChatFabCounts = DriveChatFabCounts(),
    val chats: List<DriveChatRow> = emptyList(),
    val more: Boolean = false,
)

/** What creating a Drive chat answers. */
@Serializable
data class DriveChatCreated(val sessionId: String, val chat: DriveChatRow, val workspace: DriveChatWorkspace)

/** Where an entry was or went: its folder (id and path when known) and its name. */
@Serializable
data class DriveChatPlace(val parentId: String? = null, val parentPath: String? = null, val name: String? = null)

/** One change of a group; [state] `SKIPPED` carries why Undo left it as it is. */
@Serializable
data class DriveChatChangeItem(
    val id: String,
    /** NEW_FOLDER, NEW_FILE, MOVE, RENAME, TRASH or EDIT. */
    val kind: String,
    val entryId: String,
    val entryKind: String = "",
    val before: DriveChatPlace = DriveChatPlace(),
    val after: DriveChatPlace = DriveChatPlace(),
    val state: String = "DONE",
    val reason: String? = null,
)

/** One write held for Apply, as the agent asked for it. */
@Serializable
data class DriveChatHeldItem(
    val id: String,
    val kind: String,
    val entryId: String? = null,
    val name: String = "",
    val fromPath: String? = null,
    val toPath: String? = null,
    val state: String = "PENDING",
    val reason: String? = null,
)

/** What one turn changed in Drive: one card with Undo (owner decision Q2 A). */
@Serializable
data class DriveChatChangeGroup(
    val id: String,
    val sessionId: String,
    val turnId: String,
    /** DONE, PENDING, APPLYING, UNDOING or UNDONE. */
    val status: String,
    val held: Boolean = false,
    val createdAt: String = "",
    val appliedAt: String? = null,
    val undoneAt: String? = null,
    val counts: Map<String, Int> = emptyMap(),
    val total: Int = 0,
    val skipped: Int = 0,
    val items: List<DriveChatChangeItem> = emptyList(),
    val heldItems: List<DriveChatHeldItem> = emptyList(),
)

@Serializable
data class DriveChatWriter(val kind: String = "OWNER", val sessionId: String? = null, val sessionTitle: String? = null)

/** One side of an overwrite question: a file as it was when the chat asked. */
@Serializable
data class DriveChatQuestionFile(
    val entryId: String,
    val path: String,
    val sizeBytes: Long = 0,
    val modifiedAt: String = "",
    val lastWriter: DriveChatWriter = DriveChatWriter(),
)

@Serializable
data class DriveChatDestination(val parentId: String, val name: String)

@Serializable
data class DriveChatOutcome(val entryId: String, val path: String, val name: String)

/** A move or rename onto a live file the chat would not make on its own, asked of the owner on a card (owner Q4 A). */
@Serializable
data class DriveChatQuestion(
    val id: String,
    val sessionId: String,
    val turnId: String,
    /** OPEN, ANSWERING, ANSWERED or STALE. */
    val status: String,
    /** KEEP_BOTH or REPLACE. */
    val choice: String? = null,
    val moving: DriveChatQuestionFile,
    val existing: DriveChatQuestionFile,
    val destination: DriveChatDestination? = null,
    val outcome: DriveChatOutcome? = null,
    val reason: String? = null,
    val createdAt: String = "",
    val answeredAt: String? = null,
)

@Serializable
internal data class DriveChatGroups(val groups: List<DriveChatChangeGroup> = emptyList())

@Serializable
internal data class DriveChatQuestions(val questions: List<DriveChatQuestion> = emptyList())

/** The folder and selection a Drive-chat message carries ([DriveChatLogic.context]): ids, never text. */
data class DriveChatContext(val folderId: String?, val entryIds: List<String> = emptyList())

/** The words of the Drive chat, backed by the shared `drive` i18n catalog (`Drive.*`), matching web & Apple. */
object DriveChatCopy {
    private val en = OrbitL10n(UiLanguage.EN)

    fun placeholder(l10n: OrbitL10n = en): String = l10n.t(Drive.chatPlaceholder)
    val PLACEHOLDER: String get() = placeholder(en)

    /** A new chat's rows over the box while it is empty; a press fills the box and sends nothing. */
    fun examples(l10n: OrbitL10n = en): List<String> = listOf(
        l10n.t(Drive.chatExample1),
        l10n.t(Drive.chatExample2),
        l10n.t(Drive.chatExample3),
    )
    val EXAMPLES: List<String> get() = examples(en)

    fun history(l10n: OrbitL10n = en): String = l10n.t(Drive.chatHistory)
    val HISTORY: String get() = history(en)
    fun noHistory(l10n: OrbitL10n = en): String = l10n.t(Drive.chatNoHistory)
    val NO_HISTORY: String get() = noHistory(en)
    // Board docs/mocks/drive-chat/02-runs-on-cloud.html, the copy table (owner ruling 2026-12-01: c1 has no "(about 10 s)").
    fun cloudAsleep(l10n: OrbitL10n = en): String = l10n.t(Drive.chatCloudAsleep)
    val CLOUD_ASLEEP: String get() = cloudAsleep(en)
    fun cloudWaking(l10n: OrbitL10n = en): String = l10n.t(Drive.chatCloudWaking)
    val CLOUD_WAKING: String get() = cloudWaking(en)
    fun cloudWakingNote(l10n: OrbitL10n = en): String = l10n.t(Drive.chatCloudWakingNote)
    val CLOUD_WAKING_NOTE: String get() = cloudWakingNote(en)
    fun cloudOff(l10n: OrbitL10n = en): String = l10n.t(Drive.chatCloudOff)
    val CLOUD_OFF: String get() = cloudOff(en)
    fun cloudUnavailable(l10n: OrbitL10n = en): String = l10n.t(Drive.chatCloudUnavailable)
    val CLOUD_UNAVAILABLE: String get() = cloudUnavailable(en)
    fun cloudUpdating(l10n: OrbitL10n = en): String = l10n.t(Drive.chatCloudUpdating)
    val CLOUD_UPDATING: String get() = cloudUpdating(en)
    fun cloudFailed(l10n: OrbitL10n = en): String = l10n.t(Drive.chatCloudFailed)
    val CLOUD_FAILED: String get() = cloudFailed(en)
    fun cloudFencing(l10n: OrbitL10n = en): String = l10n.t(Drive.chatCloudFencing)
    val CLOUD_FENCING: String get() = cloudFencing(en)
    fun cloudDeleting(l10n: OrbitL10n = en): String = l10n.t(Drive.chatCloudDeleting)
    val CLOUD_DELETING: String get() = cloudDeleting(en)
    fun openCloud(l10n: OrbitL10n = en): String = l10n.t(Drive.chatCloudOpen)
    val OPEN_CLOUD: String get() = openCloud(en)
    fun noModel(l10n: OrbitL10n = en): String = l10n.t(Drive.chatCloudNoModelTitle)
    val NO_MODEL: String get() = noModel(en)
    fun noModelNote(l10n: OrbitL10n = en): String = l10n.t(Drive.chatCloudNoModelBody)
    val NO_MODEL_NOTE: String get() = noModelNote(en)
    fun addModel(l10n: OrbitL10n = en): String = l10n.t(Drive.chatCloudAddModel)
    val ADD_MODEL: String get() = addModel(en)
    fun notProvisioned(l10n: OrbitL10n = en): String = l10n.t(Drive.chatCloudNotProvisionedTitle)
    val NOT_PROVISIONED: String get() = notProvisioned(en)
    fun notProvisionedNote(l10n: OrbitL10n = en): String = l10n.t(Drive.chatCloudNotProvisionedBody)
    val NOT_PROVISIONED_NOTE: String get() = notProvisionedNote(en)
    fun setUp(l10n: OrbitL10n = en): String = l10n.t(Drive.chatCloudSetUp)
    val SET_UP: String get() = setUp(en)
    fun newChat(l10n: OrbitL10n = en): String = l10n.t(Drive.chatNew)
    val NEW_CHAT: String get() = newChat(en)
    fun close(l10n: OrbitL10n = en): String = l10n.t(Drive.chatClose)
    val CLOSE: String get() = close(en)
    fun sendFailed(l10n: OrbitL10n = en): String = l10n.t(Drive.chatSendFailed)
    val SEND_FAILED: String get() = sendFailed(en)
    fun offline(machine: String, l10n: OrbitL10n = en): String = l10n.t(Drive.chatOffline, mapOf("machine" to machine))
    fun orbitAttached(l10n: OrbitL10n = en): String = l10n.t(Drive.chatOrbitAttached)
    val ORBIT_ATTACHED: String get() = orbitAttached(en)

    // The round button: its look is its icon, these are its accessibility label.
    fun fabIdle(l10n: OrbitL10n = en): String = l10n.t(Drive.chatFabIdle)
    val FAB_IDLE: String get() = fabIdle(en)
    fun fabWorking(l10n: OrbitL10n = en): String = l10n.t(Drive.chatFabWorking)
    val FAB_WORKING: String get() = fabWorking(en)
    fun fabUpdated(l10n: OrbitL10n = en): String = l10n.t(Drive.chatUpdated)
    val FAB_UPDATED: String get() = fabUpdated(en)
    fun fabNeedsYou(n: Int, l10n: OrbitL10n = en): String = l10n.t(Drive.chatFabNeedsYou, mapOf("count" to n))

    fun folder(name: String, l10n: OrbitL10n = en): String = l10n.t(Drive.chatFolderLabel, mapOf("name" to name))

    /**
     * The grey line under the box (web `driveChatScope`, board drive-chat 03 ② ④): what a message carries — the folder open and the
     * files selected — as `In Scans`, `In Scans · 3 files selected`; the top level names no folder. Null when there is nothing to say.
     */
    fun scope(folderName: String?, topLevel: Boolean, selected: Int, l10n: OrbitL10n = en): String? {
        val files = if (selected <= 0) null else l10n.t(Drive.chatScopeFilesSelected, mapOf("count" to selected))
        val where = if (topLevel) return files else folderName?.let { l10n.t(Drive.chatScopeInFolder, mapOf("folder" to it)) } ?: return files
        return if (files != null) "$where · $files" else where
    }

    // The cards.
    fun changesTitle(l10n: OrbitL10n = en): String = l10n.t(Drive.changesTitle)
    val CHANGES_TITLE: String get() = changesTitle(en)
    fun needsYou(l10n: OrbitL10n = en): String = l10n.t(Drive.changesNeedsYou)
    val NEEDS_YOU: String get() = needsYou(en)
    fun undone(l10n: OrbitL10n = en): String = l10n.t(Drive.changesUndone)
    val UNDONE: String get() = undone(en)
    fun applying(l10n: OrbitL10n = en): String = l10n.t(Drive.changesApplying)
    val APPLYING: String get() = applying(en)
    fun undoing(l10n: OrbitL10n = en): String = l10n.t(Drive.changesUndoing)
    val UNDOING: String get() = undoing(en)
    fun showAll(l10n: OrbitL10n = en): String = l10n.t(Drive.changesShowAll)
    val SHOW_ALL: String get() = showAll(en)
    fun showLess(l10n: OrbitL10n = en): String = l10n.t(Drive.changesShowLess)
    val SHOW_LESS: String get() = showLess(en)
    fun undo(l10n: OrbitL10n = en): String = l10n.t(Drive.changesUndo)
    val UNDO: String get() = undo(en)
    fun apply(l10n: OrbitL10n = en): String = l10n.t(Drive.changesApply)
    val APPLY: String get() = apply(en)
    fun replaceTitle(l10n: OrbitL10n = en): String = l10n.t(Drive.replaceTitle)
    val REPLACE_TITLE: String get() = replaceTitle(en)
    fun keepBoth(l10n: OrbitL10n = en): String = l10n.t(Drive.replaceKeepBoth)
    val KEEP_BOTH: String get() = keepBoth(en)
    fun replace(l10n: OrbitL10n = en): String = l10n.t(Drive.replaceReplace)
    val REPLACE: String get() = replace(en)
    fun alreadyThere(l10n: OrbitL10n = en): String = l10n.t(Drive.replaceAlreadyThere)
    val ALREADY_THERE: String get() = alreadyThere(en)
    fun incoming(l10n: OrbitL10n = en): String = l10n.t(Drive.replaceIncoming)
    val INCOMING: String get() = incoming(en)
    fun replaced(l10n: OrbitL10n = en): String = l10n.t(Drive.replaceReplaced)
    val REPLACED: String get() = replaced(en)
    fun noLongerOpen(l10n: OrbitL10n = en): String = l10n.t(Drive.replaceStale)
    val NO_LONGER_OPEN: String get() = noLongerOpen(en)
    fun keptBoth(savedAs: String?, l10n: OrbitL10n = en): String =
        if (savedAs != null) l10n.t(Drive.replaceKeptBothSavedAs, mapOf("name" to savedAs))
        else l10n.t(Drive.replaceKeptBoth)

    fun done(n: Int, l10n: OrbitL10n = en): String = l10n.t(Drive.changesDone, mapOf("count" to n))
    fun pending(n: Int, l10n: OrbitL10n = en): String = l10n.t(Drive.changesPending, mapOf("count" to n))
    fun more(n: Int, l10n: OrbitL10n = en): String = l10n.t(Drive.changesMore, mapOf("count" to n))
    fun skipped(n: Int, l10n: OrbitL10n = en): String = l10n.t(Drive.changesSkipped, mapOf("count" to n))
}

/** The round button's four looks (board frame 4): idle, a turn running, something waiting on the owner, work finished while closed. */
enum class ChatFabState { IDLE, WORKING, NEEDS_YOU, UPDATED }

/** A list row's mark, left by a Drive chat's change until the row is opened. */
enum class DriveMark(val label: String, val key: String) {
    NEW("New", Drive.markNew),
    MOVED("Moved", Drive.markMoved),
    RENAMED("Renamed", Drive.markRenamed);

    fun label(l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String = l10n.t(key)
}

/** One line of a change card: `Moved` and what it was done to. */
data class DriveChangeLine(val id: String, val kind: String, val detail: String)

/** The one button a blocked frame may carry, and where it goes. */
enum class DriveChatAction(val key: String) {
    /** The Orbit Cloud machine page, where Retry is. */
    OPEN_CLOUD(Drive.chatCloudOpen),
    /** Machines & models, to sign in an engine or add a model key. */
    ADD_MODEL(Drive.chatCloudAddModel),
    /** Machines & models' managed runner setup. */
    SET_UP(Drive.chatCloudSetUp);

    val label: String get() = label(OrbitL10n(UiLanguage.EN))
    fun label(l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String = l10n.t(key)
}

/**
 * What a new Drive chat's panel draws, from `cloud.state` (board 02-runs-on-cloud: (a) empty chat, c1 asleep, b1–b6 one frame per refusal):
 * [Open] is the empty chat with its composer, under the line "Runs on Orbit Cloud", and [asleep] the line that says sending wakes the runner;
 * [Blocked] is a title, the server's reason where the board draws one, and a button only where it can fix the problem.
 */
sealed interface DriveChatFrame {
    data class Open(val asleep: Boolean) : DriveChatFrame
    data class Blocked(val title: String, val note: String? = null, val action: DriveChatAction? = null) : DriveChatFrame
}

/** The Drive chat's reading rules: the same as the web's, so the clients agree on every card. */
object DriveChatLogic {
    /** The engines a Drive chat runs on (@orbit/shared DRIVE_CHAT_ENGINES): only those that ignore the drive's own project config. */
    val ENGINES = listOf("claude")

    private val en = OrbitL10n(UiLanguage.EN)

    /** The frame of a new chat for what the server says of Orbit Cloud. */
    fun frame(cloud: DriveChatCloud, l10n: OrbitL10n = en): DriveChatFrame = when (cloud.state) {
        "READY" -> DriveChatFrame.Open(asleep = false)
        "ASLEEP" -> DriveChatFrame.Open(asleep = true)
        "UPDATING" -> DriveChatFrame.Blocked(DriveChatCopy.cloudUpdating(l10n))
        "NO_MODEL" -> DriveChatFrame.Blocked(DriveChatCopy.noModel(l10n), DriveChatCopy.noModelNote(l10n), DriveChatAction.ADD_MODEL)
        "NOT_PROVISIONED" -> DriveChatFrame.Blocked(DriveChatCopy.notProvisioned(l10n), DriveChatCopy.notProvisionedNote(l10n), DriveChatAction.SET_UP)
        "FAILED" -> failed(cloud.reason?.message, l10n)
        "UNAVAILABLE" -> DriveChatFrame.Blocked(DriveChatCopy.cloudUnavailable(l10n))
        else -> DriveChatFrame.Blocked(DriveChatCopy.cloudOff(l10n))
    }

    /** FAILED says its state in the title and the server's reason under it (owner ruling 2026-12-01): fencing keeps the link, deleting has none. */
    private fun failed(reason: String?, l10n: OrbitL10n): DriveChatFrame.Blocked = when {
        reason?.contains("is FENCING") == true -> DriveChatFrame.Blocked(DriveChatCopy.cloudFencing(l10n), reason, DriveChatAction.OPEN_CLOUD)
        reason?.contains("is DELETING") == true || reason?.contains("is DELETED") == true -> DriveChatFrame.Blocked(DriveChatCopy.cloudDeleting(l10n), reason)
        else -> DriveChatFrame.Blocked(DriveChatCopy.cloudFailed(l10n), reason, DriveChatAction.OPEN_CLOUD)
    }

    /**
     * What the composer reads of a new Drive chat in place of a workspace row: the hidden workspace is no row of any list, and does not
     * exist before the first chat, so the composer starts from `cloud.seed` on the Orbit Cloud runner (`lastEngine`, `lastProvider`, `lastModel`).
     */
    fun composerDetail(cloud: DriveChatCloud, workspace: DriveChatWorkspace?): JsonObject = buildJsonObject {
        // The composer's menu is fixed to the engine its draft starts on, so a seed that names an engine Drive chats do not run on
        // (the server never sends one) still starts on Claude Code, with that engine's provider and default model.
        val seed = cloud.seed?.takeIf { it.engine in ENGINES } ?: DriveChatSeed(engine = ENGINES.first())
        put("id", workspace?.id ?: "")
        put("name", workspace?.name ?: "Drive")
        cloud.runnerId?.let { put("runnerId", it) }
        put("lastEngine", seed.engine ?: ENGINES.first())
        put("lastProvider", seed.provider)
        put("provider", seed.provider)
        put("providerBuiltin", seed.providerBuiltin)
        seed.model?.let { put("lastModel", it) }
    }

    /** How many items a card lists before "and N more". */
    const val PREVIEW = 4
    /** The most items one message may name as selected. */
    const val SELECTION_MAX = 200

    /** The round button's look and its label: needs-you first, then working, then updated. */
    fun fab(needsYou: Int, working: Boolean, updated: Boolean, l10n: OrbitL10n = en): Pair<ChatFabState, String> = when {
        needsYou > 0 -> ChatFabState.NEEDS_YOU to DriveChatCopy.fabNeedsYou(needsYou, l10n)
        working -> ChatFabState.WORKING to DriveChatCopy.fabWorking(l10n)
        updated -> ChatFabState.UPDATED to DriveChatCopy.fabUpdated(l10n)
        else -> ChatFabState.IDLE to DriveChatCopy.fabIdle(l10n)
    }

    /** Which chat the sheet opens on: the one that needs the owner, else the most recent open one, else null (a new chat). */
    fun toOpen(chats: List<DriveChatRow>): String? {
        val rows = chats.filter { it.open && !it.completed }
        return (rows.firstOrNull { it.needsYou > 0 } ?: rows.firstOrNull())?.sessionId
    }

    private val kindLabelKey = mapOf(
        "NEW_FOLDER" to Drive.kindNewFolder,
        "NEW_FILE" to Drive.kindNewFile,
        "MOVE" to Drive.kindMoved,
        "RENAME" to Drive.kindRenamed,
        "TRASH" to Drive.kindToTrash,
        "EDIT" to Drive.kindEdited,
    )

    private fun kindLabel(kind: String, l10n: OrbitL10n): String = kindLabelKey[kind]?.let { l10n.t(it) } ?: kind

    private fun itemLine(item: DriveChatChangeItem, l10n: OrbitL10n): DriveChangeLine {
        val kind = kindLabel(item.kind, l10n)
        val detail = when (item.kind) {
            "RENAME" -> "${item.before.name.orEmpty()} → ${item.after.name.orEmpty()}"
            "MOVE" -> "${item.after.name.orEmpty()} → ${item.after.parentPath ?: l10n.t(Drive.title)}"
            "TRASH" -> item.before.name.orEmpty()
            else -> item.after.name.orEmpty()
        }
        return DriveChangeLine(item.id, kind, detail)
    }

    private fun heldLine(item: DriveChatHeldItem, l10n: OrbitL10n): DriveChangeLine {
        val kind = kindLabel(item.kind, l10n)
        val detail = if (item.kind == "MOVE" || item.kind == "RENAME") "${item.fromPath ?: item.name} → ${item.toPath.orEmpty()}" else item.name
        return DriveChangeLine(item.id, kind, detail)
    }

    /** What a group's card lists: what was made, or for a group held for Apply what is held. */
    fun lines(group: DriveChatChangeGroup, l10n: OrbitL10n = en): List<DriveChangeLine> =
        if (group.status == "PENDING") group.heldItems.map { heldLine(it, l10n) } else group.items.map { itemLine(it, l10n) }

    /** The card's state word on its head: Done · N changes, Needs you, Applying…, Undoing…, Undone. */
    fun state(group: DriveChatChangeGroup, l10n: OrbitL10n = en): String = when (group.status) {
        "UNDONE" -> DriveChatCopy.undone(l10n)
        "PENDING" -> DriveChatCopy.needsYou(l10n)
        "APPLYING" -> DriveChatCopy.applying(l10n)
        "UNDOING" -> DriveChatCopy.undoing(l10n)
        else -> DriveChatCopy.done(group.total, l10n)
    }

    fun groupNeedsYou(group: DriveChatChangeGroup): Boolean = group.status == "PENDING"
    fun questionNeedsYou(question: DriveChatQuestion): Boolean = question.status == "OPEN" || question.status == "ANSWERING"

    /** What waits on the owner beyond the approvals the chats list counts: held groups and open questions. */
    fun needYou(groups: List<DriveChatChangeGroup>, questions: List<DriveChatQuestion>): Int =
        groups.count(::groupNeedsYou) + questions.count(::questionNeedsYou)

    /** What an answered or stale question says in place of its buttons; null while it is open. */
    fun answered(question: DriveChatQuestion, l10n: OrbitL10n = en): String? = when (question.status) {
        "ANSWERED" -> if (question.choice == "REPLACE") DriveChatCopy.replaced(l10n) else DriveChatCopy.keptBoth(question.outcome?.name, l10n)
        "STALE" -> question.reason ?: DriveChatCopy.noLongerOpen(l10n)
        else -> null
    }

    /** One side of an overwrite card: who last wrote it, as the list says it. */
    fun writer(file: DriveChatQuestionFile, l10n: OrbitL10n = en): String {
        val w = file.lastWriter
        return when {
            w.kind == "OWNER" -> l10n.t(Drive.you)
            w.sessionTitle != null -> l10n.t(Drive.agentInSession, mapOf("title" to w.sessionTitle))
            w.kind == "AGENT" -> l10n.t(Drive.anAgent)
            else -> l10n.t(Drive.anotherMachine)
        }
    }

    private val markOf = mapOf("NEW_FOLDER" to DriveMark.NEW, "NEW_FILE" to DriveMark.NEW, "MOVE" to DriveMark.MOVED, "RENAME" to DriveMark.RENAMED)

    /**
     * The rows the chats' groups left marked, entry id → (mark, the item that left it): created, moved in or renamed by a group that is
     * made (not held, not undone), by an item that stood. An entry changed twice shows the latest.
     */
    fun marks(groups: List<DriveChatChangeGroup>): Map<String, Pair<DriveMark, String>> {
        val marks = LinkedHashMap<String, Pair<DriveMark, String>>()
        for (group in groups.sortedBy { it.createdAt }) {
            if (group.status != "DONE") continue
            for (item in group.items) {
                val mark = markOf[item.kind] ?: continue
                if (item.state == "DONE") marks[item.entryId] = mark to item.id
            }
        }
        return marks
    }

    /**
     * Where each card goes in the conversation, as the web places them: after the last row of its turn. [rowFirstSeqs] is each row's
     * first event seq, in order; [lastSeqOfTurn] the last seq each turn's events reach. Answers card key → row index; a card whose turn
     * is not among the events read is left out, and drawn under the conversation.
     */
    fun place(rowFirstSeqs: List<Long>, lastSeqOfTurn: (String) -> Long?, cards: List<Pair<String, String>>): Map<String, Int> {
        val placed = LinkedHashMap<String, Int>()
        for ((key, turnId) in cards) {
            val anchor = lastSeqOfTurn(turnId) ?: continue
            val index = rowFirstSeqs.indexOfLast { it <= anchor }
            if (index >= 0) placed[key] = index
        }
        return placed
    }

    /**
     * The body of `POST /api/drive/chats`. The folder chip shown goes as `folderId` (null at the top level); none shown — crossed out —
     * goes as `noFolder`, so the agent is told of no folder rather than of the top level.
     */
    fun createBody(text: String, clientTurnId: String, context: DriveChatContext?, composer: JsonObject = JsonObject(emptyMap()),
        attachmentIds: List<String> = emptyList()): JsonObject = buildJsonObject {
        put("text", text)
        put("clientTurnId", clientTurnId)
        if (context == null) put("noFolder", true)
        else {
            put("folderId", context.folderId)
            if (context.entryIds.isNotEmpty()) putJsonArray("entryIds") { context.entryIds.take(SELECTION_MAX).forEach { add(it) } }
        }
        if (attachmentIds.isNotEmpty()) putJsonArray("attachmentIds") { attachmentIds.forEach { add(it) } }
        for (key in listOf("engine", "model", "permissionMode", "effort", "fastMode")) composer[key]?.let { put(key, it) }
    }

    /**
     * What the "Orbit attached:" line under the owner's message names of the `<orbit_drive_chat>` note delivery appended to it
     * (drive/drive-chat-notes.ts): the folder the owner had open and how many items they selected, off the block's opening tag —
     * `Folder · Scans · 12 files`, `Folder · Drive` at the top level. Null when the note names neither (the chat's standing guidance
     * alone is not something the owner attached).
     */
    fun noteLabel(note: String?, l10n: OrbitL10n = en): String? {
        if (note == null) return null
        val head = Regex("<${NOTE_TAG}((?:\\s+[\\w-]+=\"[^\"]*\")*)\\s*>").find(note) ?: return null
        val attributes = Regex("([\\w-]+)=\"([^\"]*)\"").findAll(head.groupValues[1]).associate { m ->
            m.groupValues[1] to m.groupValues[2].replace("&quot;", "\"").replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
        }
        val folder = attributes["folder"]?.let { path -> path.trimEnd('/').substringAfterLast('/').ifEmpty { l10n.t(Drive.title) } }
        val selected = attributes["selected"]?.toIntOrNull()?.takeIf { it > 0 }
        val parts = listOfNotNull(
            folder?.let { DriveChatCopy.folder(it, l10n) },
            selected?.let { DriveLogic.files(it, l10n) },
        )
        return parts.takeIf { it.isNotEmpty() }?.joinToString(" · ")
    }

    /** The tag of the note every delivered Drive-chat turn may carry. */
    const val NOTE_TAG = "orbit_drive_chat"

    /** What a later message carries of the page beside its words: `{ driveContext }`, or nothing when the chip was crossed out. */
    fun turnContext(context: DriveChatContext?): JsonObject? = context?.let {
        buildJsonObject {
            putJsonObject("driveContext") {
                put("folderId", it.folderId)
                if (it.entryIds.isNotEmpty()) putJsonArray("entryIds") { it.entryIds.take(SELECTION_MAX).forEach { id -> add(id) } }
            }
        }
    }
}

/** The Drive chat's doors (apiserver drive/drive-chat.ts and drive-chat-changes.ts, at the `drive/chats` prefix). */
class DriveChatApi(private val api: OrbitApi, private val handle: SessionHandle) {
    suspend fun list(q: String? = null, offset: Int = 0): DriveChatList =
        decode(api.request(handle, ApiRequest(listOf("drive", "chats"), query = listOfNotNull(q?.trim()?.takeIf { it.isNotEmpty() }?.let { "q" to it },
            offset.takeIf { it > 0 }?.let { "offset" to it.toString() }))).requireSuccess(), DriveChatList.serializer())

    suspend fun create(body: JsonObject): DriveChatCreated =
        decode(send(listOf("drive", "chats"), body), DriveChatCreated.serializer())

    suspend fun groups(sessionId: String): List<DriveChatChangeGroup> =
        decode(api.request(handle, ApiRequest(listOf("drive", "chats", sessionId, "groups"))).requireSuccess(), DriveChatGroups.serializer()).groups

    suspend fun questions(sessionId: String): List<DriveChatQuestion> =
        decode(api.request(handle, ApiRequest(listOf("drive", "chats", sessionId, "questions"))).requireSuccess(), DriveChatQuestions.serializer()).questions

    suspend fun undo(sessionId: String, groupId: String): DriveChatChangeGroup =
        decode(send(listOf("drive", "chats", sessionId, "groups", groupId, "undo")), DriveChatChangeGroup.serializer())

    suspend fun apply(sessionId: String, groupId: String): DriveChatChangeGroup =
        decode(send(listOf("drive", "chats", sessionId, "groups", groupId, "apply")), DriveChatChangeGroup.serializer())

    /** The owner's answer to an overwrite question: `KEEP_BOTH` or `REPLACE`. */
    suspend fun answer(sessionId: String, questionId: String, choice: String): DriveChatQuestion =
        decode(send(listOf("drive", "chats", sessionId, "questions", questionId), buildJsonObject { put("choice", choice) }), DriveChatQuestion.serializer())

    private suspend fun send(path: List<String>, body: JsonObject? = null): ApiResponse =
        api.request(handle, ApiRequest(path, HttpMethod.POST, body = body?.toString()?.encodeToByteArray())).requireSuccess()

    private fun <T> decode(response: ApiResponse, serializer: kotlinx.serialization.DeserializationStrategy<T>): T = Wire.decode(response.body, serializer)
}
