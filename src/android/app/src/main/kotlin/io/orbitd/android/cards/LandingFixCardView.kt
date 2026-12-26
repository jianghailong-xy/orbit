package io.orbitd.android.cards

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.attachments.ImageViewer
import io.orbitd.android.attachments.ImageViewerPage
import io.orbitd.android.attachments.decodeAttachmentImage
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.reader.AgentTone
import io.orbitd.android.reader.LandingFix
import io.orbitd.android.reader.LandingSessionModel
import io.orbitd.android.text.LocalReaderResources
import io.orbitd.android.ui.LocalOrbitColors
import java.io.ByteArrayInputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject

/**
 * A failed landing handed to this task's own session (contract revision 42, §12.5 W6; board docs/mocks/landing-fix-own-session ② b,
 * ruled 2026-11-22): `From Orbit · Landing` with what failed on its chip, what Orbit could not land and where, the files that conflicted
 * (or the lines the check printed), the turn's three steps, and its footer. Under it, once this
 * session's fix has been queued to land again, the line that says so (② b ③), read from the landing's own record.
 */
@Composable
internal fun LandingFixCardView(card: InteractionCard, event: RunEvent?) {
    val turn = remember(card.key) { LandingFixTurns.parse(card.source.text("text")) } ?: return
    val l10n = LocalOrbitL10n.current
    val words = remember(l10n.language) { LandingFixWords(l10n) }
    val key = card.key
    val tone = LocalOrbitColors.current.needsYou
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val shape = RoundedCornerShape(12.dp)
    val landing = turn.landingSessionId
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Column(Modifier.conversationCard().testTag(key).background(tone.copy(alpha = 0.08f), shape).border(1.dp, tone.copy(alpha = 0.3f), shape)
            .padding(horizontal = 12.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(painterResource(R.drawable.ic_warning), null, Modifier.size(14.dp), tint = tone)
                Text(l10n.t(Projects.landingFixFromOrbitLanding), Modifier.weight(1f).testTag("$key:head"),
                    style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = tone, maxLines = 1)
                Text(
                    when (turn.state) {
                        "CONFLICT" -> words.CONFLICT
                        "AGENT_CHECK_FAILED" -> words.AGENT_CHECK_FAILED
                        else -> words.CHECK_FAILED
                    },
                    Modifier.testTag("$key:kind")
                        .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(50)).border(1.dp, tone.copy(alpha = 0.35f), RoundedCornerShape(50))
                        .padding(horizontal = 8.dp, vertical = 2.dp), style = MaterialTheme.typography.labelSmall, color = tone, maxLines = 1,
                )
            }
            Text(words.couldNotLand(turn.target), Modifier.testTag("$key:title"), style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold)
            val code = SpanStyle(fontFamily = FontFamily.Monospace, background = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.07f))
            Text(buildAnnotatedString {
                append(LandingFixTurns.sentence(turn, l10n))
                turn.targetSha?.let { append(l10n.t(Projects.landingFixAt)); withStyle(code) { append(" $it ") } }
                append(l10n.t(Projects.landingFixSentenceEnd) + " ")
                withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(words.NOTHING_WAS_PUSHED) }
            }, Modifier.testTag("$key:sentence"), style = MaterialTheme.typography.bodyMedium)
            if (turn.agentChecks.isNotEmpty()) {
                Column(
                    Modifier.fillMaxWidth().testTag("$key:agent-checks"),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    turn.agentChecks.forEachIndexed { idx, check ->
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(8.dp))
                                .border(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.25f), RoundedCornerShape(8.dp))
                                .padding(horizontal = 10.dp, vertical = 8.dp)
                                .testTag("$key:agent-check:$idx"),
                            verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text("✕", style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold), color = MaterialTheme.colorScheme.error)
                            Text(
                                l10n.t(Projects.landingCardAgentBadge),
                                Modifier
                                    .background(AgentTone.copy(alpha = 0.14f), RoundedCornerShape(4.dp))
                                    .padding(horizontal = 6.dp, vertical = 2.dp),
                                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = AgentTone,
                            )
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(check.name, style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold))
                                Text(check.summary, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                            }
                        }
                    }
                }
            }
            if (turn.evidenceFiles.isNotEmpty()) {
                LandingFixEvidenceStrip(turn.evidenceFiles, key)
            }
            if (turn.quoted.isNotEmpty()) SelectionContainer {
                Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface, RoundedCornerShape(8.dp)).padding(horizontal = 10.dp, vertical = 8.dp)
                    .testTag("$key:quoted"), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    turn.quoted.forEach { Text(it, style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace)) }
                }
            }
            Column(Modifier.testTag("$key:steps"), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                turn.steps.forEachIndexed { index, step ->
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("${index + 1}.", style = MaterialTheme.typography.bodyMedium)
                        Text(LandingFixTurns.step(turn, step, l10n), style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
            HorizontalDivider(color = tone.copy(alpha = 0.25f))
            Text(words.footer(turn.targetWords(l10n)), Modifier.testTag("$key:foot"),
                style = MaterialTheme.typography.bodySmall, color = secondary)
        }
        landing?.let { LandingAgainLine(it, event, key) }
    }
}

/**
 * `↻ Landing 4be19c2 again` (board ② b ③): this session's fix, landing again — the first fix this session made after the
 * card's turn, as the landing's record says it (`FIXED_BY_SESSION`). Nothing until there is one.
 */
@Composable
private fun LandingAgainLine(landingId: String, event: RunEvent?, key: String) {
    val resources = LocalReaderResources.current
    val app = LocalContext.current.applicationContext as? OrbitApplication
    val live = app?.realtime?.state?.collectAsState()?.value
    val authorized = resources != null && live?.handle === resources.handle && live?.session?.id == resources.sessionId
    var detail by remember(landingId) { mutableStateOf<JsonObject?>(null) }
    LaunchedEffect(resources, landingId, authorized, live?.session?.snapshotReads) {
        if (!authorized) return@LaunchedEffect
        try { detail = CardAuthority(resources!!.auth, resources.handle).get(listOf("sessions", landingId)) as? JsonObject }
        catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { }
    }
    val sha = LandingFix.fixLandingAgain(LandingSessionModel.view(detail), resources?.sessionId, event?.ts) ?: return
    val line = LandingFixWords(LocalOrbitL10n.current).landingAgain(sha)
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        Row(Modifier.background(muted.copy(alpha = 0.1f), CircleShape)
            .padding(horizontal = 12.dp, vertical = 6.dp).testTag("$key:again"), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(painterResource(R.drawable.ic_refresh), null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.primary)
            Text(buildAnnotatedString {
                append(line.substringBefore(sha))
                withStyle(SpanStyle(fontFamily = FontFamily.Monospace, color = MaterialTheme.colorScheme.onSurface)) { append(sha) }
                append(line.substringAfter(sha))
            }, style = MaterialTheme.typography.bodySmall, color = muted)
        }
    }
}

/** Failing `AGENT_CHECK` evidence screenshots attached to the author's landing-fix turn (§11.3, mockup 04). */
@Composable
private fun LandingFixEvidenceStrip(files: List<LandingFixEvidenceFile>, key: String) {
    val resources = LocalReaderResources.current
    val danger = MaterialTheme.colorScheme.error
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val l10n = LocalOrbitL10n.current
    Column(
        Modifier.fillMaxWidth().testTag("$key:evidence"),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        files.forEachIndexed { idx, file ->
            var bitmap by remember(file.fileId) { mutableStateOf<android.graphics.Bitmap?>(null) }
            var stored by remember(file.fileId) { mutableStateOf<ByteArray?>(null) }
            var viewing by remember(file.fileId) { mutableStateOf(false) }
            LaunchedEffect(resources, file.fileId) {
                if (resources == null || !file.mimeType.startsWith("image/")) return@LaunchedEffect
                bitmap = try {
                    val bytes = resources.auth.request(
                        resources.handle,
                        ApiRequest(listOf("attachments", file.fileId), maxResponseBytes = 10L * 1024 * 1024),
                    ).body
                    stored = bytes
                    withContext(Dispatchers.Default) { decodeAttachmentImage({ ByteArrayInputStream(bytes) }, maxDimension = 1024) }
                } catch (cancel: CancellationException) { throw cancel }
                catch (_: Exception) { null }
            }
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(danger.copy(alpha = 0.06f), RoundedCornerShape(10.dp))
                    .border(1.dp, danger.copy(alpha = 0.28f), RoundedCornerShape(10.dp))
                    .padding(10.dp)
                    .testTag("$key:evidence:$idx"),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                bitmap?.let { img ->
                    Image(
                        bitmap = img.asImageBitmap(),
                        contentDescription = file.label ?: file.name,
                        alignment = Alignment.TopCenter,
                        contentScale = ContentScale.FillWidth,
                        modifier = Modifier.fillMaxWidth().heightIn(max = 180.dp).clip(RoundedCornerShape(6.dp))
                            .clickable(role = Role.Button) { viewing = true }
                            .testTag("$key:evidence:$idx:image"),
                    )
                }
                Text(
                    file.name,
                    Modifier.testTag("$key:evidence:$idx:name"),
                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = danger,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    listOfNotNull(file.label, l10n.t(Projects.landingFixAttachedToFixTurn, mapOf("step" to file.stepName))).joinToString(" · "),
                    style = MaterialTheme.typography.labelSmall,
                    color = muted,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            stored?.takeIf { viewing }?.let { bytes ->
                ImageViewer(listOf(ImageViewerPage(file.fileId, file.name, file.mimeType) { bytes })) { viewing = false }
            }
        }
    }
}
