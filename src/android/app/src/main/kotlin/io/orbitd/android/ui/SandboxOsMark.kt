package io.orbitd.android.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import io.orbitd.android.R
import io.orbitd.android.core.cards.SandboxOs
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage

/** A sandbox's operating system as its logo, by its kind (docs/mocks/sandbox-os-label); a cloud for one not known here. */
internal fun sandboxOsIcon(kind: String?): Int = when (SandboxOs.of(kind)) {
    SandboxOs.LINUX -> R.drawable.ic_os_linux
    SandboxOs.WINDOWS -> R.drawable.ic_os_windows
    SandboxOs.ANDROID -> R.drawable.ic_os_android
    SandboxOs.MACOS -> R.drawable.ic_os_apple
    null -> R.drawable.ic_cloud
}

/** "Linux · orbit-sandbox", its system's name in [strong]. */
internal fun sandboxMachine(kind: String?, detail: String?, strong: Color,
                            l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): AnnotatedString = buildAnnotatedString {
    val os = SandboxOs.of(kind)
    if (os != null) withStyle(SpanStyle(color = strong, fontWeight = FontWeight.SemiBold)) { append(os.title(l10n)) }
    if (os != null && detail != null) append(" · ")
    if (detail != null) append(detail)
}
