package io.orbitd.android.reader

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.directory.SessionChat
import io.orbitd.android.directory.SessionChatPlace
import io.orbitd.android.i18n.LocalOrbitL10n

/** The badge a conversation opened from Feishu or DingTalk starts with (OrbitKit `SessionChatBadgeView`): `Feishu · Release crew`. */
@Composable
internal fun SessionChatBadge(badge: String) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Text(badge, Modifier.widthIn(max = 240.dp).background(muted.copy(alpha = 0.08f), CircleShape)
        .border(BorderStroke(1.dp, muted.copy(alpha = 0.25f)), CircleShape).padding(horizontal = 8.dp, vertical = 2.dp).testTag("session-chat-badge"),
        style = MaterialTheme.typography.labelMedium, color = muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

/** Above the message box while other people are sent the next answer too (OrbitKit `SessionAnswersToLine`), its name in bold. */
@Composable
internal fun SessionAnswersToLine(place: SessionChatPlace) {
    val line = SessionChat.answersToLine(place, LocalOrbitL10n.current)
    val at = place.name?.let(line::lastIndexOf) ?: -1
    val strong = SpanStyle(color = MaterialTheme.colorScheme.onSurface, fontWeight = FontWeight.SemiBold)
    Text(buildAnnotatedString {
        append("↗ ")
        append(line)
        if (at >= 0) addStyle(strong, at + 2, at + 2 + place.name!!.length)
    }, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag("session-answers-to"),
        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}
