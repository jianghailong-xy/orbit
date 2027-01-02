package io.orbitd.android.core.teams

import io.orbitd.android.core.cards.objects
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.realtime.sameId
import java.net.URI
import java.net.URISyntaxException
import java.net.URLDecoder
import java.time.Duration
import java.time.Instant
import java.time.OffsetDateTime
import java.time.format.DateTimeParseException
import java.util.Locale
import kotlinx.serialization.json.JsonObject
import kotlin.math.ceil

/** What the app draws of a person's accounts and of a team's work (docs/mocks/team-accounts, boards 3 and 5; OrbitKit
 * TeamAccounts.swift, whose words these are). */
object TeamAccounts {
    // Colour and monogram

    /** A team's colour comes from its name, the same on every client: FNV-1a over the trimmed, lower-cased name. */
    fun colorIndex(name: String): Int {
        var hash = 0x811c9dc5u
        for (byte in name.trim().lowercase(Locale.ROOT).encodeToByteArray()) hash = (hash xor byte.toUByte().toUInt()) * 0x01000193u
        return (hash % palette.size.toUInt()).toInt()
    }

    /** One team colour as the line and the monogram draw it, and as text on a dark ground (0xRRGGBB). */
    data class Tint(val solid: Int, val onDark: Int)
    val palette = listOf(
        Tint(0x2563eb, 0x8ab0ff), Tint(0x7c3aed, 0xb79bff), Tint(0xbe185d, 0xf58ab5), Tint(0x4d7c0f, 0xa3cf5f),
        Tint(0xb45309, 0xf0a35e), Tint(0x0369a1, 0x64bdf0), Tint(0xa21caf, 0xe58bee), Tint(0x0f8a7e, 0x4fd1c3),
    )

    fun monogram(name: String): String = name.trim().let { text ->
        if (text.isEmpty()) "?" else text.substring(0, text.offsetByCodePoints(0, 1)).uppercase(Locale.ROOT)
    }

    // The account row, the sheet and the chip

    /** "Team · 6 members", "Personal · only you". */
    fun subtitle(account: AccountSummary): String =
        if (account.isTeam) "Team · ${count(account.memberCount, "member")}" else "Personal · only you"

    /** The sheet's row also says what you are there: "Team · 6 members · Admin". */
    fun sheetSubtitle(account: AccountSummary): String =
        if (account.isTeam) "${subtitle(account)} · ${account.role.label}" else subtitle(account)

    /** The account the app is in, of the accounts it knows; the person's own where nothing else is named. */
    fun current(accounts: List<AccountSummary>, acting: String?): AccountSummary? =
        accounts.firstOrNull { it.isAccount(acting) } ?: accounts.firstOrNull { !it.isTeam }

    fun others(accounts: List<AccountSummary>, current: AccountSummary?): List<AccountSummary> = accounts.filter { it.id != current?.id }

    /** "3 waiting in other accounts:", or null where nothing waits elsewhere. */
    fun waitingElsewhere(accounts: List<AccountSummary>, current: AccountSummary?): String? =
        others(accounts, current).sumOf { it.waiting }.takeIf { it > 0 }?.let { "$it waiting in other accounts:" }

    fun switched(account: AccountSummary): String = "Switched to ${account.name}"

    private fun count(n: Int, noun: String) = "$n $noun${if (n == 1) "" else "s"}"

    // A row's line under its title

    /** The line under a row's title: [locked] draws the lock before it (only its own people see the row), and [waitsOnYou] is a line of
     * its own, in amber. */
    data class RowLine(val text: String, val locked: Boolean = false, val waitsOnYou: String? = null)

    /** The people and the team a row is read with. */
    data class Reader(val userId: String?, val teamName: String, val members: AccountMembers? = null) {
        fun isYou(id: String?): Boolean = sameId(id, userId)

        /** "you", a member's name, or null for nobody the team knows. */
        fun name(id: String?): String? = if (isYou(id)) "you" else members?.member(id)?.shownName

        /** The same in a sentence, where somebody who left is still said. Null until the members are read. */
        internal fun person(id: String): String? = name(id) ?: if (members == null) null else "a former member"

        /** Whom a record of a decision names (web `useDecidedBy`): null when it was the reader, whose sentence says "you", else the words
         * for the member who decided, for the sentence's `ByMember` twin. No reader is a personal account, which is always "you". */
        fun decidedBy(id: String?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? = when {
            id == null -> l10n.t(Sessions.deciderMember)
            isYou(id) -> null
            members == null -> l10n.t(Sessions.deciderAnotherMember)
            else -> members.member(id)?.shownName ?: l10n.t(Sessions.deciderFormerMember)
        }
    }

    /** Whether what this work asks for is asked of somebody else: the team lists a shared row for everybody, and only the one in charge
     * is asked. */
    fun waitsOnAnother(standing: WorkStanding?, reader: Reader?): Boolean = when {
        standing == null || reader == null -> false
        // Its person left: the owners answer, which the reader's own row among the members says they are or are not.
        standing.handedOverToOwners == true -> reader.members?.member(reader.userId)?.let { it.role != AccountRole.OWNER } ?: false
        else -> standing.responsibleId != null && !reader.isYou(standing.responsibleId)
    }

    /** The Mine list says who sees the row and who asked for it; the Team list says who is in charge. [status] is the row's own word
     * ("Running", "Draft") and [waiting] what it needs ("Needs your confirmation"), which is the reader's to give only on what they are
     * in charge of. */
    fun rowLine(standing: WorkStanding, scope: WorkScope, reader: Reader, status: String?, waiting: String? = null): RowLine {
        val another = waitsOnAnother(standing, reader)
        val inCharge = when {
            standing.handedOverToOwners == true -> "the owners"
            standing.responsibleId != null -> reader.person(standing.responsibleId)
            else -> "nobody"
        }
        val asker = if (samePerson(standing.requestedById, standing.responsibleId)) null else standing.requestedById?.let(reader::person)
        val parts = mutableListOf<String>()
        if (waiting != null && another && inCharge != null) {
            parts += "Waiting on $inCharge"
        } else if (standing.visibility == WorkVisibility.ONLY_ME) {
            parts += (listOf("Only you") + listOfNotNull(asker, inCharge).filter { it != "you" && it != "nobody" }.distinct()).joinToString(" and ")
        } else if (scope == WorkScope.TEAM) {
            inCharge?.let { parts += "In charge: $it" }
            asker?.let { parts += "asked by $it" }
        } else {
            parts += "Shared with ${reader.teamName}"
            asker?.takeIf { it != "you" }?.let { parts += "asked by $it" }
            inCharge?.takeIf { it != "you" }?.let { parts += "in charge: $it" }
        }
        if (!status.isNullOrEmpty() && waiting == null) parts += status
        return RowLine(parts.joinToString(" · "), locked = standing.visibility == WorkVisibility.ONLY_ME,
            waitsOnYou = if (another) null else waiting)
    }

    const val NEEDS_YOUR_CONFIRMATION = "Needs your confirmation"
    /** How a task its person confirms is judged: in a team by whoever is in charge of it, whoever owns the team. */
    const val JUDGED_BY_PERSON_IN_CHARGE = "Judged by · the person in charge"

    /** A member's request to take a task out of the team, as an Admin sees it: who asks, and not what is in it. */
    fun moveRequestTitle(request: MoveRequest, reader: Reader?, team: String): String =
        "${reader?.members?.member(request.requestedById)?.shownName ?: "A former member"} asks to move a ${request.kind} out of $team"
    const val MOVE_REQUEST_BODY = "It would leave the team for their own account. What is in it is not shown here."

    /** A list the team has nothing in yet. */
    fun nothingShared(noun: String, team: String): String = "Nobody has shared a $noun in $team yet."

    private fun samePerson(a: String?, b: String?) = a == b || sameId(a, b)

    /** The person a row's avatar is of: who is in charge. */
    fun rowPerson(standing: WorkStanding, reader: Reader): AccountMember? =
        if (standing.handedOverToOwners == true) null else reader.members?.member(standing.responsibleId)

    // A card on somebody else's work

    /** The cards about a piece of work, which its person answers. Any other card but an admin's is the engine's, and is answered by the
     * member whose turn it is, which being in charge does not change. */
    private val workCards = setOf("orbit_task_create", "orbit_task_batch", "orbit_project_create", "orbit_dag_change",
        "orbit_blocker_resolve", "orbit_integration_skip_merge_check", "orbit_project_update_integration")
    fun answersByTurn(toolName: String?): Boolean = toolName.orEmpty() !in workCards

    /** Whether what this card creates is seen by whoever sees a project: the call files it, or one of its tasks, into one. */
    fun goesIntoProject(toolName: String?, input: JsonObject?): Boolean {
        fun filed(row: JsonObject) = !row.text("projectId").isNullOrEmpty()
        return input != null && toolName != "orbit_project_create" && (filed(input) || input.objects("tasks").any(::filed))
    }

    /** Who a card answers to, or null where that is the reader (or nobody says). */
    fun answersTo(decider: CardDecider?, reader: Reader?, byTurn: Boolean = false): String? {
        if (decider == null || decider.you) return null
        if (decider.admins) return "Answers to an admin. This changes what the whole team shares."
        val id = decider.userId ?: return "Nobody is in charge of this any more."
        val name = reader?.person(id) ?: "another member"
        return if (byTurn) "Answers to $name, whose turn is running." else "Answers to $name. Only the person in charge decides."
    }

    /** Who a card that names nobody answers to: the person in charge of the work it is about, or an Owner of what somebody left behind. */
    fun decider(standing: WorkStanding?, role: AccountRole, reader: Reader?): CardDecider? {
        if (standing == null || reader == null) return null
        return if (standing.handedOverToOwners == true) CardDecider(you = role == AccountRole.OWNER)
            else CardDecider(standing.responsibleId, you = reader.isYou(standing.responsibleId))
    }

    /** Whether this reader may pause or resume a project (`assertInCharge` on the server). */
    fun mayDecide(standing: WorkStanding?, role: AccountRole, reader: Reader?): Boolean {
        if (role <= AccountRole.VIEWER) return false
        val decider = decider(standing, role, reader) ?: return true
        return decider.you
    }

    /** The head of a card that waits for somebody else, in place of "Waiting on you". */
    fun waitingOn(decider: CardDecider, reader: Reader?): String =
        "Waiting on ${if (decider.admins) "an admin" else decider.userId?.let { reader?.name(it) } ?: "nobody yet"}"

    /** Whom a piece of work waits on, said in place of what it would ask of the reader; null where the reader is the one who answers. */
    fun waitingOnAnother(standing: WorkStanding?, role: AccountRole, reader: Reader?): String? {
        val decider = decider(standing, role, reader) ?: return null
        if (decider.you) return null
        return "Waiting on ${if (standing?.handedOverToOwners == true) "the owners"
            else decider.userId?.let { reader?.person(it) ?: "another member" } ?: "nobody yet"}"
    }

    /** Whether this reader may put somebody else in charge: the one who is, an Admin of work the team shares, an Owner of what somebody
     * left behind. */
    fun handsOver(role: AccountRole, standing: WorkStanding?, reader: Reader?): Boolean =
        standing != null && reader != null && role > AccountRole.VIEWER && (reader.isYou(standing.responsibleId) ||
            standing.visibility == WorkVisibility.TEAM && role >= AccountRole.ADMIN || leftToOwner(role, standing))

    /** Who may share it or take it back: the one in charge, or an Owner of what somebody left behind. */
    fun shares(role: AccountRole, standing: WorkStanding?, reader: Reader?): Boolean =
        standing != null && reader != null && role > AccountRole.VIEWER &&
            (reader.isYou(standing.responsibleId) || leftToOwner(role, standing))

    private fun leftToOwner(role: AccountRole, standing: WorkStanding) = role == AccountRole.OWNER && standing.handedOverToOwners == true

    /** Who may be put in charge of it: everybody who works in the team but the one who is. */
    fun successors(standing: WorkStanding?, reader: Reader?): List<AccountMember> =
        reader?.members?.members.orEmpty().filter { it.role > AccountRole.VIEWER && !sameId(it.userId, standing?.responsibleId) }

    const val HAND_OVER = "Put someone else in charge…"
    const val HAND_OVER_CAPTION = "Shown to Admins, for shared work only."
    const val HAND_OVER_TITLE = "Who decides"
    const val PUT_IN_CHARGE = "Put in charge"

    /** "“Annual plans” answers to Mei now. Whoever you choose decides from here on, in their own name." */
    fun handOverLead(work: WorkRef, reader: Reader?): String {
        val who = when {
            work.standing.handedOverToOwners == true -> "the owners"
            work.standing.responsibleId != null -> reader?.person(work.standing.responsibleId) ?: "another member"
            else -> "nobody"
        }
        return "${if (work.title.isEmpty()) "This work" else "“${work.title}”"} answers to $who now. " +
            "Whoever you choose decides from here on, in their own name."
    }

    /** What a card that creates or starts work says beside its account's chip. */
    fun whereLine(account: AccountSummary, visibility: WorkVisibility?, intoProject: Boolean, decider: CardDecider?, reader: Reader?): RowLine {
        val shared = account.isTeam && visibility == WorkVisibility.TEAM
        val project = account.isTeam && intoProject
        val isPrivate = !shared && !project && (!account.isTeam || visibility == WorkVisibility.ONLY_ME)
        val seen = when {
            project -> "Seen by whoever sees the project"
            shared -> "Everyone in ${account.name} sees it"
            isPrivate -> "Only you see it"
            else -> null
        }
        val answers = when {
            !account.isTeam || decider == null || decider.you -> "you"
            decider.admins -> "an admin"
            else -> decider.userId?.let { reader?.name(it) } ?: "nobody yet"
        }
        val runs = "runs on ${if (account.isTeam) "${account.name}’s" else "your"} runner"
        return RowLine(listOfNotNull(seen, "answers to $answers", runs).joinToString(" · "), locked = isPrivate)
    }

    const val NOT_IN_CHARGE = "NOT_IN_CHARGE"
    const val ACCOUNT_NOT_FOUND = "ACCOUNT_NOT_FOUND"

    /** A refusal a team can say better than its server does; null for any other. */
    fun refusal(error: Throwable): String? = when ((error as? ApiError)?.code) {
        "WORK_PART_OF_OTHER_WORK" -> "This belongs to a task or project. Change it there."
        "TEAM_VIEWER_NOT_IN_CHARGE" -> "A viewer can’t be in charge of work. Choose a member, an admin or an owner."
        NOT_IN_CHARGE -> "Somebody else is in charge of this now, so only they can change it."
        "TEAM_LAST_OWNER" -> "A team needs an owner. Make somebody else an owner first."
        "ANOTHER_MEMBERS_TURN" -> "Another member’s turn is running. Your message is for the next one."
        else -> null
    }

    /** Whether the server says the reader is not in the account the request named: they left it, or it is gone. */
    fun lostAccount(error: Throwable): Boolean = error is ApiError && error.status == 404 && error.code == ACCOUNT_NOT_FOUND
    fun lost(team: String?): String = "You are no longer in ${team ?: "that team"}"
    const val NOT_A_MEMBER = "You are not in that account"

    // Who can see it

    const val ONLY_ME = "Only me"
    const val ONLY_ME_DETAIL = "You, and whoever you put in charge"
    const val WHO_CAN_SEE_SESSION = "Who can see this session"
    const val WHO_CAN_SEE_TASK = "Who can see this task"
    const val ONLY_IN_CHARGE_SHARES = "Only the person in charge can change who sees it."

    /** "6 members will see all 42 messages"; without a count, "6 members will see every message". */
    fun teamSees(members: Int, messages: Int?): String {
        val all = when (messages) { null -> "every message"; 1 -> "its 1 message"; else -> "all $messages messages" }
        return "${count(members, "member")} will see $all"
    }

    /** The same of a task, whose sessions and comments are seen by whoever sees it. */
    fun teamSeesTask(members: Int): String = "${count(members, "member")} will see its sessions and comments"

    /** What goes with the session, or the task where that is the [page]: it is seen by whoever sees the work it goes by. */
    fun sharingNote(work: WorkRef, page: WorkKind = WorkKind.SESSION): String =
        (if (work.kind == page || work.kind == WorkKind.SESSION || work.title.isEmpty()) "" else "Sharing includes its ${work.kind.wire} “${work.title}”. ") +
            "You stay in charge, and you can make it private again."
    /** The way back says what it cannot undo. */
    fun privateNote(work: WorkRef, team: String, page: WorkKind = WorkKind.SESSION): String {
        val with = if (work.kind == page || work.kind == WorkKind.SESSION || work.title.isEmpty()) "" else " and its ${work.kind.wire} “${work.title}”"
        return "The rest of $team stops seeing it$with. What members have already read, they have read."
    }

    fun share(team: String): String = "Share with $team"
    const val MAKE_PRIVATE = "Make private"

    // The composer

    fun ask(account: AccountSummary): String = "Ask an agent in ${if (account.isTeam) account.name else "Personal"}…"
    fun viewsOnly(team: String): String = "You can view $team’s work. Ask an admin to make you a member to work here."
    fun newSession(visibility: WorkVisibility, team: String): String =
        if (visibility == WorkVisibility.ONLY_ME) "A new session here is private to you until you share it." else "Everyone in $team will see this session."
    /** Over a page only an Owner or Admin changes. */
    fun adminOnly(team: String): String = "Only an owner or admin of $team can change this."
    fun noMachine(team: String): String = "No machine in $team yet"
    const val NO_MACHINE_HELP = "Work runs on the team’s machines. An owner or admin can add one."

    // Settings › Visibility

    fun newWorkHeader(team: String): String = "New work in $team"
    const val NEW_WORK_ONLY_ME = "You, and whoever you put in charge. Share any item later."
    fun newWorkTeam(members: Int): String = "All ${count(members, "member")} see what you create from now on."
    fun newWorkFooter(team: String): String = "Your own choice in $team. It changes nothing that already exists."

    /** Whether landings go to GitHub under the reader's own name (board 7, ㉗ and ㉘). */
    object PushAsMeCopy {
        const val TITLE = "Pushing to GitHub"
        fun question(team: String): String = "Let $team push to GitHub under your name?"
        const val LEAD = "When work you answer for lands, Orbit would push it to GitHub as you."
        fun points(team: String): List<String> = listOf(
            "For each push, a short-lived GitHub token of yours goes to the team’s machine.",
            "That token can reach every repository Orbit’s GitHub App lets you reach, which may include repositories outside $team.",
            "If you don’t allow it, your work still lands, through a pull request.")
        fun changeLater(team: String): String = "You can change this in Settings → $team → Pushing to GitHub."
        const val ALLOW = "Allow"
        const val REFUSE = "Don’t allow"

        fun header(team: String): String = "When your work lands in $team"
        const val PULL_REQUEST = "Through a pull request"
        const val PULL_REQUEST_DETAIL = "Nothing of yours goes to the team’s machine."
        const val MY_NAME = "Push under my name"
        fun myNameDetail(team: String): String = "For each push, a short-lived GitHub token of yours goes to the team’s machine. It can reach " +
            "every repository Orbit’s GitHub App lets you reach, which may include repositories outside $team."
        fun footer(team: String): String = "Your own choice in $team. Nobody else can make it for you."
    }

    // Links

    /** A page of a team as the web writes it, `/a/<slug>/tasks/<id>`: the team, and the address inside it. A page of the person's own
     * account has no team in front. */
    fun page(url: String): Pair<String, String>? {
        val uri = web(url) ?: return null
        val path = uri.rawPath.orEmpty().split('/').filter { it.isNotEmpty() }
        if (path.size < 2 || path[0] != "a") return null
        val slug = try { URLDecoder.decode(path[1].replace("+", "%2B"), "UTF-8") } catch (_: IllegalArgumentException) { return null }
        val inside = "${uri.scheme}://${uri.rawAuthority}/" + path.drop(2).joinToString("/") +
            uri.rawQuery?.let { "?$it" }.orEmpty() + uri.rawFragment?.let { "#$it" }.orEmpty()
        return slug to inside
    }

    /** `https://<server>/team-invite#<token>` or `/join#<token>`, on any host: a self-hosted server sends its own. */
    fun link(url: String): TeamLink? {
        val uri = web(url) ?: return null
        val token = uri.fragment?.takeIf { it.isNotEmpty() } ?: return null
        return when (uri.path.orEmpty().trimEnd('/')) {
            "/team-invite" -> TeamLink.Invitation(token)
            "/join" -> TeamLink.Join(token)
            else -> null
        }
    }

    private fun web(url: String): URI? = try { URI(url) } catch (_: URISyntaxException) { null }
        ?.takeIf { it.scheme?.lowercase(Locale.ROOT) in setOf("http", "https") && it.rawAuthority != null }

    /** Why an invitation cannot be accepted (board 7, ㉔). */
    object InviteCopy {
        /** Why it cannot be accepted, as a title and a body, or null for a failure worth trying again. */
        fun refusal(error: Throwable, l10n: OrbitL10n): Pair<String, String>? = when ((error as? ApiError)?.code) {
            "TEAM_INVITE_OTHER_EMAIL" -> l10n.t(Settings.teamJoinRefuseOtherTitle) to l10n.t(Settings.teamJoinRefuseOtherText)
            "TEAM_INVITE_EXPIRED" -> l10n.t(Settings.teamJoinRefuseExpiredTitle) to l10n.t(Settings.teamJoinRefuseExpiredText)
            "TEAM_INVITE_NOT_FOUND" -> l10n.t(Settings.teamJoinRefuseNotFoundTitle) to l10n.t(Settings.teamJoinRefuseNotFoundText)
            else -> null
        }
    }

    /** "expires in 6 days", "expires within a day", "expired yesterday". */
    fun expiry(expiresAt: String?, now: Instant, l10n: OrbitL10n): String {
        val at = instant(expiresAt) ?: return "invited"
        val days = ceil(Duration.between(now, at).toMillis() / 86_400_000.0).toInt()
        return if (days <= 0) l10n.t(Settings.teamInviteExpired, mapOf("count" to -days)) else if (days == 1) "expires within a day" else "expires in $days days"
    }

    fun expired(invite: AccountInvite, now: Instant): Boolean = instant(invite.expiresAt)?.let { it <= now } ?: false

    private fun instant(at: String?): Instant? = at?.let { try { OffsetDateTime.parse(it).toInstant() } catch (_: DateTimeParseException) { null } }

    /** The roles [role] may give or invite: only an Owner makes an Owner. */
    fun grantable(role: AccountRole): List<AccountRole> = when (role) {
        AccountRole.OWNER -> AccountRole.entries.reversed()
        AccountRole.ADMIN -> listOf(AccountRole.ADMIN, AccountRole.MEMBER, AccountRole.VIEWER)
        else -> emptyList()
    }

    /** Whether [role] may change or remove a member with [other]. */
    fun manages(role: AccountRole, other: AccountRole): Boolean = role == AccountRole.OWNER || role == AccountRole.ADMIN && other != AccountRole.OWNER
}
