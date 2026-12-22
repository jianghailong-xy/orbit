package io.orbitd.android.management

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.core.i18n.LocalOrbitL10n
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.formatDate
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** The words of the Share panel's People who can reply — web `SessionGuests.tsx` and the line `ShareModal.tsx` puts under Access, and
 * OrbitKit `SessionGuestsCopy`, word for word (docs/session-guests-design.md §3). SessionGuestsCopyParityTest holds them to both. */
internal object SessionGuestsCopy {
    private val en = OrbitL10n(UiLanguage.EN)

    const val peopleWhoCanReply = "People who can reply"
    const val emailPlaceholder = "Email of an Orbit account"
    const val invite = "Invite"
    const val remove = "Remove"
    const val acknowledge = "I understand the agent won’t ask before acting on their messages"
    /** Under Access while no public link is open, in a session's panel: the people below can still reply. */
    const val privateDetail = "No public link. People you invite below can still open and reply."
    const val couldNotRemove = "Couldn't remove them"
    const val notOpenedYet = "Not opened yet"
    /** The header of the list the email field offers: people the owner has invited before (board 14-guest-suggestions). */
    const val invitedBefore = "People you’ve invited before"

    fun peopleWhoCanReply(l10n: OrbitL10n) = l10n.t(Settings.guestPeopleWhoCanReply)
    fun emailPlaceholder(l10n: OrbitL10n) = l10n.t(Settings.guestEmailPlaceholder)
    fun invite(l10n: OrbitL10n) = l10n.t(Settings.guestInvite)
    fun remove(l10n: OrbitL10n) = l10n.t(Settings.guestRemove)
    fun acknowledge(l10n: OrbitL10n) = l10n.t(Settings.guestAcknowledge)
    fun privateDetail(l10n: OrbitL10n) = l10n.t(Settings.guestPrivateDetail)
    fun couldNotRemove(l10n: OrbitL10n) = l10n.t(Settings.guestCouldNotRemove)
    fun notOpenedYet(l10n: OrbitL10n) = l10n.t(Settings.shareNotOpenedYet)
    fun invitedBefore(l10n: OrbitL10n) = l10n.t(Settings.guestInvitedBefore)

    /** The session's permission mode as the consequence line says it. */
    fun modeWords(mode: String, l10n: OrbitL10n = en) = when (mode) {
        "default" -> l10n.t(Sessions.permissionModeDefault)
        "plan" -> l10n.t(Sessions.permissionModePlan)
        "acceptEdits" -> l10n.t(Sessions.permissionModeAcceptEdits)
        "auto" -> l10n.t(Sessions.permissionModeAuto)
        "dontAsk" -> l10n.t(Sessions.permissionModeDontAsk)
        "bypassPermissions" -> l10n.t(Sessions.permissionModeBypass)
        else -> mode
    }

    /** The modes in which the agent acts on a guest's message without asking anyone first. */
    val unaskingModes = setOf("auto", "dontAsk", "bypassPermissions")

    /** What inviting someone means, said in the panel rather than in a separate warning (§3): their messages run on the owner's machine,
     * in the session's mode, on the owner's accounts. In a mode that does not ask, the line is amber ([Consequence.warns]) and says so
     * instead of promising approvals that will not come. */
    fun consequence(runnerName: String, permissionMode: String, l10n: OrbitL10n = en): Consequence {
        val warns = permissionMode in unaskingModes
        val runs = l10n.t(Settings.guestConsequenceRuns, mapOf("runner" to runnerName, "mode" to modeWords(permissionMode, l10n)))
        return if (warns) Consequence(l10n.t(Settings.guestConsequenceWontAsk, mapOf("runs" to runs)), true)
            else Consequence(l10n.t(Settings.guestConsequenceOwnerOnly, mapOf("runs" to runs)), false)
    }

    /** "12 messages today" once the guest has opened the session or written, else "Not opened yet". */
    fun activity(guest: SessionGuestPerson, l10n: OrbitL10n = en) =
        if (guest.opened || guest.messagesToday > 0) l10n.t(Settings.guestMessagesToday, mapOf("count" to guest.messagesToday))
        else notOpenedYet(l10n)

    data class Consequence(val text: String, val warns: Boolean)
}

/** One person who can reply in a session, as the owner's `GET sessions/:id/guests` lists them (`@orbit/shared` and OrbitKit
 * `SessionGuestPerson`). [messagesToday] counts since midnight UTC; [opened] is whether they have opened the session at least once. */
internal data class SessionGuestPerson(val userId: String, val name: String, val email: String, val messagesToday: Int, val opened: Boolean) {
    companion object {
        /** What all three owner routes answer, `{guests: [...]}`: the people as they now stand. */
        fun list(value: JsonElement): List<SessionGuestPerson> {
            val guests = (value as? JsonObject)?.get("guests") as? JsonArray ?: throw IllegalStateException("Missing guest list")
            return guests.map { item ->
                val o = item as? JsonObject ?: throw IllegalStateException("Invalid guest")
                SessionGuestPerson(o.text("userId").ifEmpty { throw IllegalStateException("Invalid guest") }, o.text("name"), o.text("email"),
                    (o["messagesToday"] as? JsonPrimitive)?.intOrNull ?: 0, o.flag("opened"))
            }
        }
    }
}

/** Someone the owner has invited before, to any of their sessions, as `GET sessions/:id/guests/suggestions` offers them (`@orbit/shared`
 * `SessionGuestSuggestion`): newest invitation first, people who can already reply in this session left out. */
internal data class SessionGuestSuggestion(val name: String, val email: String, val lastInvitedAt: Instant) {
    companion object {
        /** `{people: [...]}`; a row without an email or a readable time is dropped rather than failing the list. */
        fun list(value: JsonElement): List<SessionGuestSuggestion> {
            val people = (value as? JsonObject)?.get("people") as? JsonArray ?: throw IllegalStateException("Missing suggestions")
            return people.mapNotNull { item ->
                val o = item as? JsonObject ?: return@mapNotNull null
                val at = runCatching { Instant.parse(o.text("lastInvitedAt")) }.getOrNull() ?: return@mapNotNull null
                o.text("email").takeIf { it.isNotEmpty() }?.let { SessionGuestSuggestion(o.text("name"), it, at) }
            }
        }
    }
}

/** One row of the email field's list: the person, and where in their name and email the typed text matched (null: no bold). */
internal data class GuestSuggestionMatch(val person: SessionGuestSuggestion, val nameAt: Int?, val emailAt: Int?)

/**
 * What the email field of People who can reply offers (board 14-guest-suggestions; web `SessionGuests.tsx` and OrbitKit
 * `SessionGuestsPanel` hold the same rule). Empty text: the five newest. Typed text: people whose whole email, a word of their name or a
 * part of their email (split at `@ . _ + -`) starts with it, five at most. Nothing once the text is someone's whole email — that is a pick.
 */
internal object GuestSuggestions {
    const val SHOWN = 5
    private val emailSeparators = setOf('@', '.', '_', '+', '-')

    /** Where in [text] a word starting with [query] begins, words split where [separator] says; null when none does. */
    private fun wordStart(text: String, query: String, separator: (Char) -> Boolean): Int? {
        val lower = text.lowercase()
        return lower.indices.firstOrNull { i -> (i == 0 || separator(lower[i - 1])) && !separator(lower[i]) && lower.startsWith(query, i) }
    }

    fun shown(people: List<SessionGuestSuggestion>, typed: String, exclude: Set<String> = emptySet()): List<GuestSuggestionMatch> {
        val offered = people.filter { it.email.lowercase() !in exclude }
        val query = typed.trim().lowercase()
        if (query.isEmpty()) return offered.take(SHOWN).map { GuestSuggestionMatch(it, null, null) }
        if (offered.any { it.email.lowercase() == query }) return emptyList()
        return offered.mapNotNull { person ->
            val nameAt = wordStart(person.name, query) { it.isWhitespace() }
            val emailAt = wordStart(person.email, query) { it in emailSeparators }
            if (nameAt == null && emailAt == null) null else GuestSuggestionMatch(person, nameAt, emailAt)
        }.take(SHOWN)
    }

    /** "Today" on the day of the invitation, local time; otherwise "Nov 13". */
    fun whenLabel(at: Instant, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(),
                  l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String {
        val day = at.atZone(zone).toLocalDate()
        if (day == now.atZone(zone).toLocalDate()) return l10n.t(Settings.sandboxesToday)
        if (l10n.language == UiLanguage.EN) {
            return DateTimeFormatter.ofPattern("MMM d", Locale.forLanguageTag(l10n.language.tag)).format(day)
        }
        return l10n.formatDate(java.util.Date.from(at), java.util.TimeZone.getTimeZone(zone))
    }
}

/** Where and how the agent runs a guest's message: the session's machine and permission mode (OrbitKit `SessionGuestContext`, web
 * `guestContextOf`). A session that names no mode runs in Default. */
data class SessionGuestContext(val runnerName: String, val permissionMode: String)

/** People who can reply, as state (OrbitKit `SessionGuestsPanel`): an email and Invite, the guests the server listed, and whether the
 * first invite to a session in Auto, Don't ask or Bypass has the owner's tick that the agent won't ask before acting. */
internal data class SessionGuestsPanel(
    val context: SessionGuestContext,
    /** Null until the server has answered. */
    val guests: List<SessionGuestPerson>? = null,
    val email: String = "",
    /** The reason the last invite was refused, shown under the field until the email changes. */
    val error: String? = null,
    val acknowledged: Boolean = false,
    val inviting: Boolean = false,
    /** People invited before, for the email field's list; empty until the server has answered, and when it could not. */
    val suggestions: List<SessionGuestSuggestion> = emptyList(),
) {
    val consequence get() = SessionGuestsCopy.consequence(context.runnerName, context.permissionMode)
    /** The tick is asked for only before the first guest of a session that will not ask. */
    val needsAcknowledge get() = consequence.warns && guests?.isEmpty() == true
    val trimmedEmail get() = email.trim()
    val canInvite get() = trimmedEmail.isNotEmpty() && !inviting && (!needsAcknowledge || acknowledged)

    fun editEmail(value: String) = copy(email = value, error = null)
    fun loaded(people: List<SessionGuestPerson>) = copy(guests = people)
    fun invited(people: List<SessionGuestPerson>) = copy(guests = people, email = "", error = null, inviting = false)
    fun inviteFailed(reason: String) = copy(error = reason, inviting = false)
    /** What the email field offers now: never someone who can already reply here. */
    val suggested get() = GuestSuggestions.shown(suggestions, email, guests.orEmpty().map { it.email.lowercase() }.toSet())
}

internal fun sessionGuestsPath(sessionId: String) = "sessions/$sessionId/guests"

/** [text] with the [length] characters from [at] in bold. */
private fun boldFrom(text: String, at: Int?, length: Int): AnnotatedString = buildAnnotatedString {
    if (at == null || length == 0) { append(text); return@buildAnnotatedString }
    val end = (at + length).coerceAtMost(text.length)
    append(text.substring(0, at))
    withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(text.substring(at, end)) }
    append(text.substring(end))
}

/**
 * People who can reply: the Share panel's section for a session — the Android half of web `SessionGuestsSection` and iOS
 * `ShareSheet.peopleSection`. Remove takes effect at once; a refused invite says why under the field.
 */
@Composable
internal fun SessionGuestsSection(api: ManagementApi, sessionId: String, context: SessionGuestContext) {
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    val path = remember(sessionId) { sessionGuestsPath(sessionId) }
    var panel by remember(sessionId, context) { mutableStateOf(SessionGuestsPanel(context)) }
    var removing by remember(sessionId) { mutableStateOf(false) }
    var failure by remember(sessionId) { mutableStateOf<String?>(null) }
    // The field's own value, so a picked email puts the cursor at its end; anything else that changes the email (a sent invite
    // clearing it) is taken from the panel with the cursor at the end.
    var field by remember(sessionId) { mutableStateOf(TextFieldValue("")) }
    var focused by remember(sessionId) { mutableStateOf(false) }
    // The list is a convenience: when the server cannot say, the field is just a field, as before.
    suspend fun loadSuggestions() {
        try { panel = panel.copy(suggestions = SessionGuestSuggestion.list(api.get("$path/suggestions"))) }
        catch (e: CancellationException) { throw e } catch (_: Exception) {}
    }
    LaunchedEffect(path) {
        try { panel = panel.loaded(SessionGuestPerson.list(api.get(path))) }
        catch (e: CancellationException) { throw e } catch (e: Exception) { failure = personalFailure(e) }
        loadSuggestions()
    }
    fun invite() {
        if (!panel.canInvite) return
        val email = panel.trimmedEmail
        panel = panel.copy(inviting = true)
        scope.launch {
            var invited = false
            panel = try { panel.invited(SessionGuestPerson.list(api.post(path, buildJsonObject { put("email", email) }))).also { invited = true } }
            catch (e: CancellationException) { throw e } catch (e: Exception) { panel.inviteFailed(personalFailure(e)) }
            if (invited) loadSuggestions()
        }
    }
    fun remove(guest: SessionGuestPerson) {
        removing = true; failure = null
        scope.launch {
            try { panel = panel.loaded(SessionGuestPerson.list(api.delete("$path/${guest.userId}"))); loadSuggestions() }
            catch (e: CancellationException) { throw e } catch (e: Exception) { failure = "${SessionGuestsCopy.couldNotRemove(l10n)}: ${personalFailure(e)}" }
            finally { removing = false }
        }
    }
    // The Share dialog is narrower than a phone's sheet: compact buttons leave the email and the names their room.
    val compact = PaddingValues(horizontal = 12.dp, vertical = 6.dp)
    Column(Modifier.fillMaxWidth().testTag("share-people"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(SessionGuestsCopy.peopleWhoCanReply(l10n), style = MaterialTheme.typography.titleMedium)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val value = if (field.text == panel.email) field else TextFieldValue(panel.email, TextRange(panel.email.length))
            OutlinedTextField(value, { field = it; panel = panel.editEmail(it.text) },
                Modifier.weight(1f).testTag("share-people-email").onFocusChanged { focused = it.isFocused }, singleLine = true,
                placeholder = { Text(SessionGuestsCopy.emailPlaceholder(l10n), style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                isError = panel.error != null,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Send, autoCorrectEnabled = false),
                keyboardActions = KeyboardActions(onSend = { invite() }))
            Button(onClick = ::invite, enabled = panel.canInvite, contentPadding = compact) { Text(SessionGuestsCopy.invite(l10n)) }
        }
        // People invited before, under the field while it has focus. A pick fills the email and keeps the focus; it never invites.
        val suggested = if (focused) panel.suggested else emptyList()
        if (suggested.isNotEmpty()) {
            Surface(Modifier.fillMaxWidth().testTag("share-people-suggestions"), shape = MaterialTheme.shapes.small,
                tonalElevation = 2.dp, shadowElevation = 4.dp) {
                Column(Modifier.padding(vertical = 4.dp)) {
                    if (panel.email.isBlank()) Text(SessionGuestsCopy.invitedBefore(l10n), Modifier.padding(horizontal = 12.dp, vertical = 4.dp),
                        style = MaterialTheme.typography.labelSmall, color = Ink.muted)
                    val typed = panel.email.trim().length
                    suggested.forEach { match ->
                        val person = match.person
                        Row(Modifier.fillMaxWidth().testTag("share-people-suggestion:${person.email}").clickable {
                            field = TextFieldValue(person.email, TextRange(person.email.length))
                            panel = panel.editEmail(person.email)
                        }.padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Box(Modifier.size(24.dp).background(MaterialTheme.colorScheme.secondary, CircleShape), contentAlignment = Alignment.Center) {
                                Text(person.name.trim().take(1).uppercase().ifEmpty { "?" }, color = MaterialTheme.colorScheme.onSecondary,
                                    style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold)
                            }
                            Column(Modifier.weight(1f)) {
                                Text(boldFrom(person.name, match.nameAt, typed), maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(boldFrom(person.email, match.emailAt, typed), style = MaterialTheme.typography.bodySmall, color = Ink.muted,
                                    maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                            }
                            Text(GuestSuggestions.whenLabel(person.lastInvitedAt, l10n = l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted, maxLines = 1)
                        }
                    }
                }
            }
        }
        panel.error?.let { Text(it, color = Ink.red, style = MaterialTheme.typography.bodySmall) }
        failure?.let { Text(it, color = Ink.red, style = MaterialTheme.typography.bodySmall) }
        panel.guests.orEmpty().forEach { guest ->
            Row(Modifier.fillMaxWidth().testTag("share-person:${guest.email}"), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Box(Modifier.size(28.dp).background(MaterialTheme.colorScheme.primary, CircleShape), contentAlignment = Alignment.Center) {
                    Text(guest.name.trim().take(1).uppercase().ifEmpty { "?" }, color = MaterialTheme.colorScheme.onPrimary,
                        style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                }
                // Name, email and today's messages stacked, one line each, as iOS: a phone's row has no room for the web's columns.
                Column(Modifier.weight(1f)) {
                    Text(guest.name, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(guest.email, style = MaterialTheme.typography.bodySmall, color = Ink.muted, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                    Text(SessionGuestsCopy.activity(guest, l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted, maxLines = 1)
                }
                OutlinedButton(onClick = { remove(guest) }, enabled = !removing, contentPadding = compact,
                    modifier = Modifier.semantics { contentDescription = "${SessionGuestsCopy.remove(l10n)} ${guest.name}" }) { Text(SessionGuestsCopy.remove(l10n)) }
            }
        }
        val consequence = SessionGuestsCopy.consequence(panel.context.runnerName, panel.context.permissionMode, l10n)
        Text(consequence.text, style = MaterialTheme.typography.bodySmall, color = if (consequence.warns) Ink.amber else Ink.muted)
        if (panel.needsAcknowledge) {
            Row(Modifier.fillMaxWidth().toggleable(panel.acknowledged, role = Role.Checkbox) { panel = panel.copy(acknowledged = it) },
                verticalAlignment = Alignment.CenterVertically) {
                Checkbox(panel.acknowledged, null); Spacer(Modifier.width(8.dp))
                Text(SessionGuestsCopy.acknowledge(l10n), style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}
