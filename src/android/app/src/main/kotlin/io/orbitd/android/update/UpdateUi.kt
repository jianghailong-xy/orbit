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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.orbitd.android.BuildConfig
import io.orbitd.android.R
import io.orbitd.android.ui.LocalOrbitColors
import java.util.Date

/** Settings → About: the installed version, a manual check, and the state of any update in progress. */
@Composable
fun AboutSection(updates: AppUpdater, modifier: Modifier = Modifier) {
    val state by updates.state.collectAsState()
    val includeBeta by updates.includeBeta.collectAsState()
    val context = LocalContext.current
    val accent = MaterialTheme.colorScheme.primary
    val message = updateMessage(context, state)
    val action = updateAction(updates, state)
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
                stringResource(R.string.about_version, BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE),
                style = MaterialTheme.typography.titleMedium,
                textAlign = TextAlign.Center,
            )
        }

        Text(
            stringResource(R.string.about_updates),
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
                                Text(
                                    notes.take(1000),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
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
                    headlineContent = { Text(stringResource(R.string.check_for_updates), color = actionTint) },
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
                    headlineContent = { Text(stringResource(R.string.receive_beta_updates), color = toggleTint) },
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
            stringResource(R.string.receive_beta_updates_hint),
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
    val release = updates.prompt.collectAsState().value ?: return
    val state by updates.state.collectAsState()
    val action = updateAction(updates, state)
    val working = state is UpdateState.Downloading || state is UpdateState.Verifying || state is UpdateState.Installing
    AlertDialog(
        onDismissRequest = updates::dismissPrompt,
        title = { Text(stringResource(R.string.update_title)) },
        text = {
            Column(Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.update_available, release.manifest.versionName, release.manifest.versionCode))
                if (state is UpdateState.Available) release.manifest.notes.trim().takeIf { it.isNotEmpty() }?.let {
                    Text(it.take(2000), style = MaterialTheme.typography.bodySmall)
                } else UpdateProgress(state)
            }
        },
        confirmButton = {
            action?.let { (label, run) ->
                TextButton(onClick = run) { Text(if (state is UpdateState.Available) stringResource(R.string.update_now) else label) }
            }
        },
        dismissButton = {
            TextButton(onClick = updates::dismissPrompt) {
                Text(stringResource(when {
                    state is UpdateState.Available -> R.string.update_later
                    working -> R.string.update_hide
                    else -> R.string.update_close
                }))
            }
        },
    )
}

@Composable
private fun UpdateProgress(state: UpdateState) {
    val context = LocalContext.current
    updateMessage(context, state)?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
    if (state is UpdateState.Downloading) LinearProgressIndicator(
        progress = { (state.received.toFloat() / state.release.manifest.apkSize).coerceIn(0f, 1f) },
        modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
private fun updateAction(updates: AppUpdater, state: UpdateState): Pair<String, () -> Unit>? {
    val context = LocalContext.current
    return when (state) {
        is UpdateState.Available -> stringResource(R.string.update_install) to { updates.install(state.release) }
        is UpdateState.PermissionRequired -> stringResource(R.string.update_open_settings) to {
            context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")))
        }
        is UpdateState.Failed -> state.release?.takeIf { state.reason != UpdateFailure.SIGNATURE }?.let { release ->
            stringResource(R.string.update_try_again) to { updates.install(release) }
        }
        else -> null
    }
}

private fun updateMessage(context: Context, state: UpdateState): String? = when (state) {
    UpdateState.Idle -> null
    UpdateState.Disabled -> context.getString(R.string.update_disabled)
    UpdateState.Checking -> context.getString(R.string.update_checking)
    UpdateState.Current -> context.getString(R.string.update_current)
    is UpdateState.Available -> context.getString(R.string.update_available, state.release.manifest.versionName, state.release.manifest.versionCode)
    is UpdateState.Downloading -> context.getString(R.string.update_downloading,
        Formatter.formatShortFileSize(context, state.received), Formatter.formatShortFileSize(context, state.release.manifest.apkSize))
    is UpdateState.Verifying -> context.getString(R.string.update_verifying)
    is UpdateState.PermissionRequired -> context.getString(R.string.update_permission)
    is UpdateState.Installing -> context.getString(R.string.update_installing)
    is UpdateState.Failed -> when (state.reason) {
        UpdateFailure.OFFLINE -> context.getString(R.string.update_offline)
        UpdateFailure.RATE_LIMITED -> context.getString(R.string.update_rate_limited,
            DateFormat.getTimeFormat(context).format(Date(state.retryAt ?: System.currentTimeMillis())))
        UpdateFailure.CHECK_FAILED -> context.getString(R.string.update_check_failed)
        UpdateFailure.DOWNLOAD_FAILED -> context.getString(R.string.update_download_failed)
        UpdateFailure.CHECKSUM -> context.getString(R.string.update_checksum)
        UpdateFailure.SIGNATURE -> context.getString(R.string.update_signature)
        UpdateFailure.INSTALL_CANCELLED -> context.getString(R.string.update_cancelled)
        UpdateFailure.INSTALL_FAILED -> context.getString(R.string.update_install_failed)
    }
}
