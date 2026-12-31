package io.orbitd.android.management

import android.graphics.Color
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.LocalActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalConfiguration
import io.orbitd.android.i18n.OrbitL10nStore
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.core.i18n.OrbitL10n
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.orbitd.android.OrbitApplication
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.auth.DataKind
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.i18n.UiLanguagePreference
import io.orbitd.android.core.promptoptimizer.PromptOptimizer
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.translation.Translation
import io.orbitd.android.ui.OrbitTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

val LocalAppearanceChanged = staticCompositionLocalOf<(String) -> Unit> { {} }
/** The account's UI language preference (`preferences.uiLanguage`; `"system"` | `"en"` | `"zh-Hans"`, absent = `"system"`),
 * independent of Session Translation. Read with the theme from the same `users/me`, synced live via `preferences.changed`. */
val LocalUiLanguage = compositionLocalOf { UiLanguagePreference.SYSTEM.tag }
val LocalUiLanguageChanged = staticCompositionLocalOf<(String) -> Unit> { {} }
/** The account's smart model selection switch (`preferences.modelRouting`; on unless the owner turned it off, iOS
 * UserPreferences.smartModelSelection), read with the theme from the same `users/me`. While it is off no page draws smart selection:
 * the composer's ✦ (OrbitKit `ComposerLogic.smartRoute`), the task page's Suggested and tier tags, the workspace form's Task runs.
 * Settings' switch sets it the moment the server has taken the change. */
val LocalSmartSelection = compositionLocalOf { false }
val LocalSmartSelectionChanged = staticCompositionLocalOf<(Boolean) -> Unit> { {} }
/** The account's Session recaps switch (`preferences.recaps`; on unless the owner turned it off, iOS UserPreferences.showRecaps),
 * read with the theme from the same `users/me`. While it is off no session list draws the server's rolling recap: a row falls back
 * to the raw last reply it showed before the recap existed — on this page and on a project's. Settings' switch sets it the moment
 * the server has taken the change. */
val LocalSessionRecaps = compositionLocalOf { true }
val LocalSessionRecapsChanged = staticCompositionLocalOf<(Boolean) -> Unit> { {} }
/** The account's Settings › Translation (`preferences.translationEnabled` / `translationLanguage` / `translationAgentLanguage`, and the server's
 * `translationAvailable`), read with the theme from the same `users/me`. While it is on, a reply still streaming is greyed with its
 * chip and the composer carries its tag (board frames 6 and 10). Settings' switch and picker set it the moment the server has taken
 * the change. */
val LocalTranslation = compositionLocalOf { AccountTranslation() }
val LocalTranslationChanged = staticCompositionLocalOf<(AccountTranslation) -> Unit> { {} }
/** Settings › Prompt optimizer (`preferences.promptOptimizer`, absent = on, and the server's `promptOptimizerAvailable`), read with the
 * theme from the same `users/me`: whether the composer offers ✦ Optimize (docs/prompt-optimizer-design.md, iOS `PromptOptimizer.isOn`).
 * Settings' switch sets it the moment the server has taken the change. */
val LocalPromptOptimizer = compositionLocalOf { false }
val LocalPromptOptimizerChanged = staticCompositionLocalOf<(Boolean) -> Unit> { {} }
/** `users/me` as the theme's read last found it: whose picture the person's own account is drawn with. */
val LocalSignedInUser = compositionLocalOf<JsonObject?> { null }

/** [enabled]: the owner's switch; [available]: the server can translate; [language]: the owner's; [agentLanguage]: the agents'. */
data class AccountTranslation(val enabled: Boolean = false, val available: Boolean = false, val language: String = Translation.DEFAULT_LANGUAGE,
    val agentLanguage: String = Translation.DEFAULT_AGENT_LANGUAGE,
    /** "Show both languages" (`preferences.translationBilingual`, only while [enabled]): a translated message also shows the agent-language text. */
    val bilingual: Boolean = false,
    /** `translationUnavailableUntil` (board docs/ux/translation-failure-policy.html, frame 6): until when the server skips a failing
     *  translator and holds every message at once. Null while it is in use. The server does not say when it passes: see [unavailableAt]. */
    val unavailableUntil: java.time.Instant? = null) {
    /** The owner's messages are being translated now: switched on, and the server able to. */
    val on: Boolean get() = enabled && available
    /** The language an owner card's translation must be in to be drawn ([OwnerCardTranslation][io.orbitd.android.core.cards.OwnerCardTranslation]):
     *  the owner's while their translation is [on], none otherwise (web `ownerLanguageTranslation`, iOS `OwnerCardTranslations.ownerLanguage`). */
    val cardLanguage: String? get() = language.takeIf { on }
    /** Whether a message sent at [now] waits: [unavailableUntil] is still ahead. */
    fun unavailableAt(now: java.time.Instant): Boolean = unavailableUntil?.isAfter(now) == true
    companion object {
        fun of(user: JsonObject?): AccountTranslation = (user?.get("preferences") as? JsonObject).let {
            AccountTranslation(Translation.enabled(it), Translation.available(user), Translation.language(it), Translation.agentLanguage(it),
                Translation.bilingual(it), Translation.unavailableUntil(user))
        }
    }
}
// The account-wide model memory is retired (docs/workspace-default-model-design.md): a new session's model is its workspace's
// `lastModel`, and nothing here reads or writes the preferences' model map, which older clients may still write.

// androidx.activity's own defaults for the navigation bar's scrim (EdgeToEdge.kt).
private val LightScrim = Color.argb(0xe6, 0xFF, 0xFF, 0xFF)
private val DarkScrim = Color.argb(0x80, 0x1b, 0x1b, 0x1b)

/** The server owns the preferences. A new login cannot inherit the previous account's theme, or its smart model selection. */
@Composable
fun AccountAppearance(app: OrbitApplication, content: @Composable () -> Unit) {
    val auth by app.session.state.collectAsState()
    val handle = (auth as? AuthState.SignedIn)?.handle
    // `users/me` is read as the app comes to the front and as the account stream connects, which replays nothing; no account event
    // names the preferences, so none reads them (docs/list-freshness-design.md D2).
    val live by remember(app) { app.realtime.state.map { it.handle to it.controlConnects }.distinctUntilChanged() }
        .collectAsState(null to 0L)
    val revision = if (live.first === handle) live.second else 0L
    // `translation.status_changed`: the server opened, reopened or closed its skip of a failing translator — read `users/me` again.
    val translationStatus by remember(app) { app.realtime.state.map { it.accountEvents[Translation.STATUS_CHANGED_EVENT] ?: 0L }.distinctUntilChanged() }
        .collectAsState(0L)
    // `preferences.changed`: another tab or device updated account preferences (`uiLanguage`, `theme`, etc.) — read `users/me` again.
    val preferencesChanged by remember(app) { app.realtime.state.map { it.accountEvents[UiLanguagePreference.PREFERENCES_CHANGED_EVENT] ?: 0L }.distinctUntilChanged() }
        .collectAsState(0L)
    var theme by remember(handle) { mutableStateOf("system") }
    val uiPreference by app.l10nStore.preference.collectAsState()
    val uiLanguage = uiPreference.tag
    val resolvedLanguage by app.l10nStore.language.collectAsState()
    val l10n = remember(resolvedLanguage) { OrbitL10n(resolvedLanguage) }
    val context = LocalContext.current
    val configuration = LocalConfiguration.current
    val localizedConfig = remember(configuration, context, resolvedLanguage) {
        OrbitL10nStore.configuration(context, resolvedLanguage)
    }
    val localizedContext = remember(context, localizedConfig) {
        val configured = context.createConfigurationContext(localizedConfig)
        // Keep the Activity in the base-context chain for ActivityResultRegistryOwner and
        // other Compose integrations while resolving resources in the chosen language.
        object : ContextWrapper(context) {
            override fun getResources() = configured.resources
            override fun getAssets() = configured.assets
        }
    }
    var smartSelection by remember(handle) { mutableStateOf(false) }
    var sessionRecaps by remember(handle) { mutableStateOf(true) }
    var appearanceVersion by remember(handle) { mutableLongStateOf(0L) }
    var uiLanguageVersion by remember(handle) { mutableLongStateOf(0L) }
    var smartSelectionVersion by remember(handle) { mutableLongStateOf(0L) }
    var sessionRecapsVersion by remember(handle) { mutableLongStateOf(0L) }
    var translation by remember(handle) { mutableStateOf(AccountTranslation()) }
    var translationVersion by remember(handle) { mutableLongStateOf(0L) }
    var promptOptimizer by remember(handle) { mutableStateOf(false) }
    var promptOptimizerVersion by remember(handle) { mutableLongStateOf(0L) }
    var me by remember(handle) { mutableStateOf<JsonObject?>(null) }
    var restored by remember(handle) { mutableStateOf(false) }
    var resume by remember { mutableIntStateOf(0) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_RESUME) resume++ }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(handle, resume, revision, translationStatus, preferencesChanged) {
        if (handle != null) {
            // What the first frame draws in (iOS `LaunchSnapshot.user`): what this phone last knew, until the read below answers.
            if (!restored) {
                readSavedAppearance(app, handle)?.let { theme = it.theme; sessionRecaps = it.recaps }
                restored = true
            }
            val version = appearanceVersion
            val langVersion = uiLanguageVersion
            val smartVersion = smartSelectionVersion
            val recapsVersion = sessionRecapsVersion
            val translatedVersion = translationVersion
            val optimizerVersion = promptOptimizerVersion
            try {
                val user = ManagementApi(app.session, handle).get("users/me") as JsonObject
                me = user
                if (version == appearanceVersion) theme = (user["preferences"] as? JsonObject)?.text("theme") ?: "system"
                if (langVersion == uiLanguageVersion) app.l10nStore.update(handle.account, UiLanguagePreference.fromStored((user["preferences"] as? JsonObject)?.text("uiLanguage")))
                // A read that left before the switch was pressed does not take its answer back.
                if (smartVersion == smartSelectionVersion) smartSelection = smartModelSelection(user["preferences"] as? JsonObject)
                if (recapsVersion == sessionRecapsVersion) sessionRecaps = sessionRecapsEnabled(user["preferences"] as? JsonObject)
                if (translatedVersion == translationVersion) translation = AccountTranslation.of(user)
                if (optimizerVersion == promptOptimizerVersion) promptOptimizer = PromptOptimizer.isOn(user)
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { /* Keep this account's last known preference until the next refresh. */ }
        }
    }
    LaunchedEffect(handle, restored, theme, sessionRecaps) {
        if (handle != null && restored) writeSavedAppearance(app, handle, SavedAppearance(theme, sessionRecaps))
    }
    val dark = when (theme) { "dark" -> true; "light" -> false; else -> isSystemInDarkTheme() }
    // enableEdgeToEdge() sized the bars' icons for the system's mode; the account's own appearance decides them,
    // or a dark app under a light system keeps dark icons on a dark bar. Same transparent bars and scrims as before.
    val activity = LocalActivity.current as? ComponentActivity
    DisposableEffect(activity, dark) {
        activity?.enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT) { dark },
            navigationBarStyle = SystemBarStyle.auto(LightScrim, DarkScrim) { dark })
        onDispose { }
    }
    CompositionLocalProvider(LocalSignedInUser provides me, LocalAppearanceChanged provides { appearanceVersion++; theme = it },
        LocalUiLanguage provides uiLanguage, LocalUiLanguageChanged provides {
            uiLanguageVersion++
            handle?.let { account -> app.l10nStore.update(account.account, UiLanguagePreference.fromStored(it)) }
        },
        LocalOrbitL10n provides l10n, LocalContext provides localizedContext, LocalConfiguration provides localizedConfig,
        LocalSmartSelection provides smartSelection,
        LocalSmartSelectionChanged provides { smartSelectionVersion++; smartSelection = it },
        LocalSessionRecaps provides sessionRecaps, LocalSessionRecapsChanged provides { sessionRecapsVersion++; sessionRecaps = it },
        LocalTranslation provides translation, LocalTranslationChanged provides { translationVersion++; translation = it },
        LocalPromptOptimizer provides promptOptimizer, LocalPromptOptimizerChanged provides { promptOptimizerVersion++; promptOptimizer = it }) {
        OrbitTheme(darkTheme = dark, content = content)
    }
}

/** The account's preferences a launch draws with before `users/me` answers: in the account's cache, so a logout clears them. */
@Serializable
private data class SavedAppearance(val theme: String, val recaps: Boolean, val uiLanguage: String = "system")

private const val SAVED_APPEARANCE = "account-appearance"

private suspend fun readSavedAppearance(app: OrbitApplication, handle: SessionHandle): SavedAppearance? = try {
    app.session.readData(handle, DataKind.CACHE, SAVED_APPEARANCE)?.let { Wire.decode(it, SavedAppearance.serializer()) }
} catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }

private suspend fun writeSavedAppearance(app: OrbitApplication, handle: SessionHandle, appearance: SavedAppearance) = try {
    app.session.writeData(handle, DataKind.CACHE, SAVED_APPEARANCE, Wire.json.encodeToString(SavedAppearance.serializer(), appearance).encodeToByteArray())
} catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { }

