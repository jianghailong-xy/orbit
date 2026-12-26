package io.orbitd.android.update

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.provider.Settings
import android.text.format.DateFormat
import android.text.format.Formatter
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.orbitd.android.BuildConfig
import io.orbitd.android.R
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings as SettingsKeys
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.text.MarkdownText
import io.orbitd.android.ui.LocalOrbitColors
import java.net.URI
import java.util.Date

/** Settings → About: the installed version, a manual check, and the state of any update in progress. A Google Play
 *  build shows the version alone: Play updates it. */
@Composable
fun AboutSection(updates: AppUpdater, modifier: Modifier = Modifier, selfUpdate: Boolean = BuildConfig.SELF_UPDATE) {
    val l10n = LocalOrbitL10n.current
    val state by updates.state.collectAsState()
    val includeBeta by updates.includeBeta.collectAsState()
    val context = LocalContext.current
    val accent = MaterialTheme.colorScheme.primary
    val message = updateMessage(context, l10n, state)
    val action = updateAction(updates, l10n, state)
    val idle = state !is UpdateState.Disabled && state !is UpdateState.Checking && state !is UpdateState.Downloading &&
        state !is UpdateState.Verifying && state !is UpdateState.Installing

    Column(modifier.fillMaxWidth()) {
        Column(
            Modifier.fillMaxWidth().padding(top = 16.dp, bottom = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Image(
                painterResource(R.drawable.orbit_app_icon),
                contentDescription = null,
                modifier = Modifier
                    .shadow(10.dp, RoundedCornerShape(percent = 22), ambientColor = accent, spotColor = accent)
                    .size(72.dp),
            )
            Spacer(Modifier.height(14.dp))
            Text(
                l10n.t(SettingsKeys.aboutVersion, mapOf("version" to BuildConfig.VERSION_NAME, "code" to BuildConfig.VERSION_CODE)),
                style = MaterialTheme.typography.titleMedium,
                textAlign = TextAlign.Center,
            )
        }
        if (!selfUpdate) return@Column

        Text(
            l10n.t(SettingsKeys.aboutUpdates),
            Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 6.dp).semantics { heading() },
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Surface(
            shape = RoundedCornerShape(12.dp),
            color = MaterialTheme.colorScheme.surfaceVariant,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column {
                if (message != null) {
                    Column(
                        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Row(
                            Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(16.dp),
                        ) {
                            Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
                                UpdateStatusMark(state)
                            }
                            Text(
                                message,
                                Modifier.weight(1f),
                                style = MaterialTheme.typography.bodyMedium,
                                color = updateStatusColor(state),
                            )
                        }
                        if (state is UpdateState.Available) {
                            (state as UpdateState.Available).release.manifest.notes.trim().takeIf { it.isNotEmpty() }?.let { notes ->
                                FoldableReleaseNotes(
                                    notes = notes,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    onCardSurface = true,
                                )
                            }
                        }
                        if (state is UpdateState.Downloading) {
                            val downloading = state as UpdateState.Downloading
                            LinearProgressIndicator(
                                progress = { (downloading.received.toFloat() / downloading.release.manifest.apkSize).coerceIn(0f, 1f) },
                                modifier = Modifier.fillMaxWidth().height(6.dp).clip(CircleShape),
                            )
                        }
                        action?.let { (label, run) ->
                            Button(
                                onClick = run,
                                modifier = Modifier.fillMaxWidth(),
                                shape = RoundedCornerShape(10.dp),
                            ) { Text(label) }
                        }
                    }
                    HorizontalDivider()
                }
                val actionTint = if (idle) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant
                ListItem(
                    headlineContent = { Text(l10n.t(SettingsKeys.checkForUpdates), color = actionTint) },
                    leadingContent = {
                        Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
                            Icon(painterResource(R.drawable.ic_refresh), null, Modifier.size(20.dp), tint = actionTint)
                        }
                    },
                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                    modifier = Modifier.clickable(enabled = idle, role = Role.Button, onClick = updates::checkNow),
                )
                HorizontalDivider()
                val toggleTint = if (idle) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant
                ListItem(
                    headlineContent = { Text(l10n.t(SettingsKeys.receiveBetaUpdates), color = toggleTint) },
                    leadingContent = {
                        Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
                            Icon(painterResource(R.drawable.ic_rocket), null, Modifier.size(20.dp), tint = toggleTint)
                        }
                    },
                    trailingContent = { Switch(checked = includeBeta, onCheckedChange = null, enabled = idle) },
                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                    modifier = Modifier.toggleable(
                        value = includeBeta,
                        enabled = idle,
                        role = Role.Switch,
                        onValueChange = updates::setIncludeBeta,
                    ),
                )
            }
        }
        Text(
            l10n.t(SettingsKeys.receiveBetaUpdatesHint),
            Modifier.padding(start = 16.dp, end = 16.dp, top = 6.dp),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun UpdateStatusMark(state: UpdateState) {
    when (state) {
        UpdateState.Checking, is UpdateState.Verifying, is UpdateState.Installing ->
            CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
        UpdateState.Current ->
            Icon(painterResource(R.drawable.ic_check_circle), null, Modifier.size(20.dp), tint = LocalOrbitColors.current.success)
        is UpdateState.Available, is UpdateState.Downloading ->
            Icon(painterResource(R.drawable.ic_download), null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.primary)
        is UpdateState.PermissionRequired ->
            Icon(painterResource(R.drawable.ic_warning), null, Modifier.size(20.dp), tint = LocalOrbitColors.current.needsYou)
        is UpdateState.Failed ->
            Icon(painterResource(R.drawable.ic_warning), null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.error)
        UpdateState.Disabled, UpdateState.Idle ->
            Icon(painterResource(R.drawable.ic_info), null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun updateStatusColor(state: UpdateState): Color = when (state) {
    is UpdateState.Failed -> MaterialTheme.colorScheme.error
    UpdateState.Disabled, UpdateState.Checking, is UpdateState.Verifying, is UpdateState.Installing ->
        MaterialTheme.colorScheme.onSurfaceVariant
    else -> MaterialTheme.colorScheme.onSurface
}

/** Shows what an automatic check found, then follows that update through download and installation. */
@Composable
fun UpdatePromptHost(updates: AppUpdater, content: @Composable () -> Unit) {
    content()
    val context = LocalContext.current
    val confirmation by updates.confirmation.collectAsState()
    LaunchedEffect(confirmation) {
        val intent = confirmation ?: return@LaunchedEffect
        updates.confirmationShown()
        try {
            context.startActivity(intent)
        } catch (e: ActivityNotFoundException) {
            updates.onInstallStatus(PackageInstaller.STATUS_FAILURE, null)
        }
    }
    val l10n = LocalOrbitL10n.current
    val release = updates.prompt.collectAsState().value ?: return
    val state by updates.state.collectAsState()
    val action = updateAction(updates, l10n, state)
    val working = state is UpdateState.Downloading || state is UpdateState.Verifying || state is UpdateState.Installing
    AlertDialog(
        onDismissRequest = updates::dismissPrompt,
        title = { Text(l10n.t(SettingsKeys.updateTitle)) },
        text = {
            Column(Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(l10n.t(SettingsKeys.updateAvailable, mapOf("version" to release.manifest.versionName, "code" to release.manifest.versionCode)))
                if (state is UpdateState.Available) release.manifest.notes.trim().takeIf { it.isNotEmpty() }?.let { notes ->
                    UpdateReleaseNotes(notes)
                } else UpdateProgress(state)
            }
        },
        confirmButton = {
            action?.let { (label, run) ->
                TextButton(onClick = run) { Text(if (state is UpdateState.Available) l10n.t(SettingsKeys.updateNow) else label) }
            }
        },
        dismissButton = {
            TextButton(onClick = updates::dismissPrompt) {
                Text(l10n.t(when {
                    state is UpdateState.Available -> SettingsKeys.updateLater
                    working -> SettingsKeys.updateHide
                    else -> Common.close
                }))
            }
        },
    )
}

@Composable
private fun FoldableReleaseNotes(
    notes: String,
    color: Color,
    onCardSurface: Boolean,
    collapsedMaxHeight: Dp = 280.dp,
) {
    val l10n = LocalOrbitL10n.current
    val foldable = notes.length > 600 || notes.count { it == '\n' } >= 10
    var expanded by rememberSaveable(notes) { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Box(
            if (foldable && !expanded) Modifier.fillMaxWidth().heightIn(max = collapsedMaxHeight).clipToBounds()
            else Modifier.fillMaxWidth(),
        ) {
            UpdateReleaseNotes(notes, color = color, onCardSurface = onCardSurface)
        }
        if (foldable) {
            TextButton(
                onClick = { expanded = !expanded },
                contentPadding = PaddingValues(horizontal = 0.dp, vertical = 0.dp),
            ) {
                Text(l10n.t(if (expanded) SettingsKeys.updateNotesShowLess else SettingsKeys.updateNotesShowMore))
            }
        }
    }
}

/** Renders Markdown release notes at the compact scale of the update card and dialog. */
@Composable
private fun UpdateReleaseNotes(
    notes: String,
    color: Color = LocalContentColor.current,
    onCardSurface: Boolean = false,
) {
    val context = LocalContext.current
    val base = MaterialTheme.typography
    val colors = MaterialTheme.colorScheme
    val compactTypography = remember(base) {
        base.copy(
            headlineLarge = base.bodyMedium.copy(fontWeight = FontWeight.Bold),
            headlineMedium = base.bodySmall.copy(fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold),
            titleMedium = base.bodySmall.copy(fontWeight = FontWeight.SemiBold),
            bodyLarge = base.bodySmall,
            bodyMedium = base.bodySmall,
        )
    }
    val compactColors = remember(colors, onCardSurface) {
        // Inline code and quotes inside MarkdownText paint surfaceVariant; contrast them against a surfaceVariant card.
        if (onCardSurface) colors.copy(surfaceVariant = colors.onSurface.copy(alpha = 0.08f))
        else colors
    }
    MaterialTheme(colorScheme = compactColors, typography = compactTypography) {
        CompositionLocalProvider(
            LocalContentColor provides color,
            LocalTextStyle provides compactTypography.bodyLarge,
        ) {
            MarkdownText(
                source = notes,
                modifier = Modifier.fillMaxWidth(),
                open = { raw -> openUpdateLink(context, raw) },
            )
        }
    }
}

private fun openUpdateLink(context: Context, raw: String) {
    val allowed = runCatching { URI(raw).scheme?.lowercase() in setOf("https", "http", "mailto") }.getOrDefault(false)
    if (!allowed) return
    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(raw))) }
}

@Composable
private fun UpdateProgress(state: UpdateState) {
    val context = LocalContext.current
    val l10n = LocalOrbitL10n.current
    updateMessage(context, l10n, state)?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
    if (state is UpdateState.Downloading) LinearProgressIndicator(
        progress = { (state.received.toFloat() / state.release.manifest.apkSize).coerceIn(0f, 1f) },
        modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
private fun updateAction(updates: AppUpdater, l10n: OrbitL10n, state: UpdateState): Pair<String, () -> Unit>? {
    val context = LocalContext.current
    return when (state) {
        is UpdateState.Available -> l10n.t(SettingsKeys.updateInstall) to { updates.install(state.release) }
        is UpdateState.PermissionRequired -> l10n.t(SettingsKeys.updateOpenSettings) to {
            context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")))
        }
        is UpdateState.Failed -> state.release?.takeIf { state.reason != UpdateFailure.SIGNATURE }?.let { release ->
            l10n.t(SettingsKeys.updateTryAgain) to { updates.install(release) }
        }
        else -> null
    }
}

private fun updateMessage(context: Context, l10n: OrbitL10n, state: UpdateState): String? = when (state) {
    UpdateState.Idle -> null
    UpdateState.Disabled -> l10n.t(SettingsKeys.updateDisabled)
    UpdateState.Checking -> l10n.t(SettingsKeys.updateChecking)
    UpdateState.Current -> l10n.t(SettingsKeys.updateCurrent)
    is UpdateState.Available -> l10n.t(SettingsKeys.updateAvailable, mapOf("version" to state.release.manifest.versionName, "code" to state.release.manifest.versionCode))
    is UpdateState.Downloading -> l10n.t(SettingsKeys.updateDownloading, mapOf(
        "received" to Formatter.formatShortFileSize(context, state.received),
        "total" to Formatter.formatShortFileSize(context, state.release.manifest.apkSize),
    ))
    is UpdateState.Verifying -> l10n.t(SettingsKeys.updateVerifying)
    is UpdateState.PermissionRequired -> l10n.t(SettingsKeys.updatePermission)
    is UpdateState.Installing -> l10n.t(SettingsKeys.updateInstalling)
    is UpdateState.Failed -> when (state.reason) {
        UpdateFailure.OFFLINE -> l10n.t(SettingsKeys.updateOffline)
        UpdateFailure.RATE_LIMITED -> l10n.t(SettingsKeys.updateRateLimited, mapOf(
            "time" to DateFormat.getTimeFormat(context).format(Date(state.retryAt ?: System.currentTimeMillis())),
        ))
        UpdateFailure.CHECK_FAILED -> l10n.t(SettingsKeys.updateCheckFailed)
        UpdateFailure.DOWNLOAD_FAILED -> l10n.t(SettingsKeys.updateDownloadFailed)
        UpdateFailure.CHECKSUM -> l10n.t(SettingsKeys.updateChecksum)
        UpdateFailure.SIGNATURE -> l10n.t(SettingsKeys.updateSignature)
        UpdateFailure.INSTALL_CANCELLED -> l10n.t(SettingsKeys.updateCancelled)
        UpdateFailure.INSTALL_FAILED -> l10n.t(SettingsKeys.updateInstallFailed)
    }
}
