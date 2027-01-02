package io.orbitd.android.core.teams

import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.protocol.SignInMethods
import java.util.Locale

// Making a team and getting people into it (docs/team-onboarding-design.md, docs/mocks/team-create): what the pages of it decide
// (OrbitKit TeamSetup.swift). The words are the catalog's (`Settings.team…`), the same as the web's.

/** A link somebody opened to get into a team. */
sealed interface TeamLink {
    /** An invitation sent to one address: joining by it is immediate. */
    data class Invitation(val token: String) : TeamLink { override fun toString() = "Invitation([redacted])" }
    /** The team's own link: whoever has it may ask, and an owner or admin lets each person in. */
    data class Join(val token: String) : TeamLink { override fun toString() = "Join([redacted])" }
    /** An invitation to the reader's own address, picked among their accounts. */
    data class Mine(val invitation: TeamInvitation) : TeamLink
}

/** One of the pages over the whole app that make a team, welcome somebody to one, or let somebody in (Waiting on you, on the request a
 * notification is about). */
enum class TeamPage { CREATE, GET_STARTED, INVITE, WELCOME, WAITING }

object TeamSetup {
    // Inviting several people at once

    private val separators = Regex("[\\s,;\\uFF0C\\uFF1B\\u3000]+")
    private val address = Regex("[^\\s@]+@[^\\s@.]+(\\.[^\\s@.]+)+")

    /** The addresses in what was typed or pasted, each once. `Mei <MEI@acme.com>` gives `mei@acme.com`, and "mei" beside it: a word that
     * is no address is told, not dropped. */
    fun addresses(text: String): List<String> =
        text.split(separators).map { it.trim('<', '>', '"', '\'', '(', ')').lowercase(Locale.ROOT) }.filter { it.isNotEmpty() }.distinct()

    fun isAddress(text: String): Boolean = address.matches(text)

    /** Whether the next address would be refused the same way: the day's limit, the seats, or a server that did not answer. */
    fun stopsAll(error: Throwable): Boolean =
        error !is ApiError || error.status == 403 || error.status == 429 || error.status >= 500 || error.code == "TEAM_SEATS_FULL"

    // What a new team still needs

    /** The lines of Get started. Null is still being read. */
    data class Progress(val people: Boolean, val workspace: Boolean?, val shared: Boolean?) {
        /** Whether a line is known to be open. */
        val unfinished: Boolean get() = !people || workspace == false || shared == false
        val lead: String get() = if (workspace != true) Settings.teamStartLead else if (people && shared == true) Settings.teamStartLeadDone else Settings.teamStartLeadReady
    }

    // Joining

    fun joinsAs(role: AccountRole): String = when (role) {
        AccountRole.OWNER -> Settings.teamJoinRoleOwner
        AccountRole.ADMIN -> Settings.teamJoinRoleAdmin
        AccountRole.MEMBER -> Settings.teamJoinRoleMember
        AccountRole.VIEWER -> Settings.teamJoinRoleViewer
    }

    /** Whether somebody with no account can open one here, and how. This app offers no Sign in with Apple. */
    fun signupLine(methods: SignInMethods): String =
        if (methods.google && methods.googleSignup) Settings.teamJoinSignupGoogle else Settings.teamJoinNoSignup

    /** Where somebody who just got in starts: what the team shares, or, for who manages it, the team's own first page. */
    fun firstPage(role: AccountRole): TeamPage? = if (role >= AccountRole.ADMIN) null else TeamPage.WELCOME
}
