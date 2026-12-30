package io.orbitd.android.push

import io.orbitd.android.core.i18n.generated.Notifications
import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.AtomicFile
import io.orbitd.android.EXTRA_ACCOUNT
import io.orbitd.android.i18n.OrbitL10nStore
import io.orbitd.android.MainActivity
import io.orbitd.android.R
import io.orbitd.android.core.cards.OwnerRequests
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.encodeToString
import java.io.File

/** System notifications carry only a navigation intent, never an approval mutation. */
class PushNotifications(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)
    private val history = AtomicFile(File(context.noBackupFilesDir, "push/seen-events.json"))
    private var seen = runCatching { Wire.json.decodeFromString<List<String>>(history.readFully().decodeToString()) }
        .getOrDefault(emptyList()).takeLast(128).toMutableList()

    /** The channel needs-you alerts post to. Android never raises an existing channel's importance,
     * so 482b132e8's DEFAULT `orbit.needs-you` is replaced by a new HIGH channel (pops up like the iOS
     * banner) unless its user changed that importance, which then stays theirs. */
    val needsYou: String = manager.getNotificationChannel(LEGACY_NEEDS_YOU).let { legacy ->
        if (legacy?.hasUserSetImportance() == true) LEGACY_NEEDS_YOU
        else { if (legacy != null) manager.deleteNotificationChannel(LEGACY_NEEDS_YOU); NEEDS_YOU }
    }

    init { updateLocale() }

    fun updateLocale() {
        val l10n = OrbitL10nStore.of(context).l10n
        val channels = listOf(
            Triple(needsYou, l10n.t(Notifications.needsReplyChannel), NotificationManager.IMPORTANCE_HIGH),
            Triple(SESSIONS, l10n.t(Notifications.sessionsChannel), NotificationManager.IMPORTANCE_DEFAULT),
            Triple(UPDATES, l10n.t(Notifications.updatesChannel), NotificationManager.IMPORTANCE_DEFAULT),
        )
        for ((id, title, importance) in channels) {
            // Keep the channel's id and user-chosen settings; Android allows its name to be updated.
            val channel = manager.getNotificationChannel(id) ?: NotificationChannel(id, title, importance)
            channel.name = title
            manager.createNotificationChannel(channel)
        }
    }

    fun permitted(): Boolean = Build.VERSION.SDK_INT < 33 ||
        context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    fun allowed(channel: String? = null): Boolean = manager.areNotificationsEnabled() && permitted() &&
        (channel == null || manager.getNotificationChannel(channel)?.importance?.let { it != NotificationManager.IMPORTANCE_NONE } == true)

    @Synchronized fun hasSeen(message: PushMessage) = "${message.registrationKey}:${message.eventId}" in seen
    @Synchronized fun remember(message: PushMessage) {
        val key = "${message.registrationKey}:${message.eventId}"
        seen.remove(key); seen.add(key)
        seen = seen.takeLast(128).toMutableList()
        val stream = history.startWrite()
        try { stream.write(Wire.json.encodeToString(seen).encodeToByteArray()); history.finishWrite(stream) }
        catch (error: Exception) { history.failWrite(stream); throw error }
    }

    /** [silent] keeps the entry in the tray without sound, vibration or heads-up: the platform has no
     * per-post switch, so (as NotificationCompat.setSilent does) it joins a group without a summary
     * and lets only the summary alert. */
    fun show(message: PushMessage, data: Map<String, String>, silent: Boolean = false): Boolean {
        val link = message.link
        val channel = channel(message)
        if (!allowed(channel)) return false
        val tag = tag(message)
        // A unique identifier prevents PendingIntent extras from one notification replacing another.
        // Without an object route (a headless agent message) the tap still opens Orbit, as on iOS.
        val intent = (link?.let { Intent(Intent.ACTION_VIEW, Uri.parse(it), context, MainActivity::class.java) }
            ?: Intent(Intent.ACTION_MAIN, null, context, MainActivity::class.java).addCategory(Intent.CATEGORY_LAUNCHER))
            .putExtra(EXTRA_ACCOUNT, message.payload.accountId).setIdentifier(tag).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val pending = PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val extras = Bundle().apply { putBundle(DATA, bundle(data)) }
        val notification = Notification.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_notification).setContentTitle(message.payload.title)
            .setContentText(message.payload.body).setStyle(Notification.BigTextStyle().bigText(message.payload.body))
            .setContentIntent(pending).setAutoCancel(true).setOnlyAlertOnce(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setCategory(if (message.payload.isReminder || message.payload.isOwnerRequest || message.payload.isOwnerDecision) Notification.CATEGORY_REMINDER else Notification.CATEGORY_STATUS)
            .addExtras(extras)
            .apply { ownerRequestActions(message, data, tag).forEach(::addAction) }
            .apply { if (silent) setGroup(SILENT_GROUP).setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY) }
            .build()
        return try { manager.notify(tag, 0, notification); true } catch (_: SecurityException) { false }
    }

    /** An owner request's two actions: the kind's own (Provide key, Answer, Mark done, Review), which opens the conversation that asked
     * on the request's card, its input focused, and Later, which puts it off for an hour on this device ([OwnerRequestLaterReceiver]). Neither ends the request, and a
     * SECRET has no inline reply: a key is typed only into its card. */
    private fun ownerRequestActions(message: PushMessage, data: Map<String, String>, tag: String): List<Notification.Action> {
        val link = message.payload.ownerRequestLink ?: return emptyList()
        val l10n = OrbitL10nStore.of(context).l10n
        val primary = message.payload.ownerRequestKind?.let { OwnerRequests.pushAction(it, l10n) }?.let { label ->
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(link), context, MainActivity::class.java)
                .putExtra(EXTRA_ACCOUNT, message.payload.accountId).setIdentifier("$tag:open").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            Notification.Action.Builder(Icon.createWithResource(context, R.drawable.ic_notification), label,
                PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)).build()
        }
        val later = Notification.Action.Builder(Icon.createWithResource(context, R.drawable.ic_clock), l10n.t(Notifications.later),
            OwnerRequestLaterReceiver.pending(context, OwnerRequestLaterReceiver.LATER, data, "$tag:later")).build()
        return listOfNotNull(primary, later)
    }

    fun active(): List<PushMessage> = manager.activeNotifications.filter { it.tag?.startsWith(PREFIX) == true }.mapNotNull {
        val data = it.notification.extras.getBundle(DATA) ?: return@mapNotNull null
        PushMessage.parse(data.keySet().mapNotNull { key -> data.getString(key)?.let { value -> key to value } }.toMap())
    }
    fun cancel(message: PushMessage) { manager.cancel(tag(message), 0) }
    @Synchronized fun clear() {
        manager.activeNotifications.filter { it.tag?.startsWith(PREFIX) == true }.forEach { manager.cancel(it.tag, it.id) }
        seen.clear(); history.delete()
    }
    fun channel(message: PushMessage) = when {
        message.payload.isReminder || message.payload.kind == "confirmation-problems" || message.payload.isOwnerRequest ||
            message.payload.isOwnerDecision ||
            // A scheduled task's failure or hold files a Waiting on you item; the push names it.
            (message.payload.kind == PushPayload.SCHEDULE && message.payload.ownerRequestId != null) ||
            // A condition that cannot be read files its can't-read card in Waiting on you (§5.3).
            message.payload.kind == PushPayload.CONDITION -> needsYou
        message.payload.sessionId != null -> SESSIONS
        else -> UPDATES
    }
    private fun tag(message: PushMessage) = "$PREFIX${message.registrationKey}:${message.notificationKey}"
    companion object {
        const val NEEDS_YOU = "orbit.needs-you.alert"
        const val LEGACY_NEEDS_YOU = "orbit.needs-you"
        const val SILENT_GROUP = "orbit.silent"
        const val SESSIONS = "orbit.sessions"
        const val UPDATES = "orbit.updates"
        private const val PREFIX = "orbit:"
        private const val DATA = "orbit.push.data"
        internal fun bundle(data: Map<String, String>) = Bundle().apply { data.forEach { (key, value) -> putString(key, value) } }
        internal fun map(bundle: Bundle?): Map<String, String> =
            bundle?.keySet()?.mapNotNull { key -> bundle.getString(key)?.let { key to it } }?.toMap().orEmpty()
    }
}
