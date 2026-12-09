package io.orbitd.android.composer

import androidx.compose.ui.test.*
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

/** A07-13 (iOS 0557592f8): the model menu opens on the engine the session runs on — the CLI's product name, `Claude Code` for a
 * DeepSeek key it writes through — where it used to say "Current: <provider slug> · <model>". */
class EngineTitleTest : ComposerShellTest() {
    @Test fun theMenuIsTitledByTheCliThatRunsTheSession() {
        ComposerShell.providers = """[{"slug":"deepseek","label":"DeepSeek","runtime":"claude","presetSlug":"deepseek",
            "models":[{"value":"deepseek-chat","label":"DeepSeek Chat"}]}]"""
        ComposerShell.session = mapOf("provider" to JsonPrimitive("deepseek"), "model" to JsonPrimitive("deepseek-chat"))
        signIn(); openSession(); openModelMenu()
        compose.onNodeWithTag("composer-engine-title").assertTextEquals("Claude Code")
        assertEquals("the engine leads what the menu offers", "Claude Code", menuLines().firstOrNull())
        assertTrue(menuLines().none { it.startsWith("Current:") })
        assertTrue(menuLines().none { it == "Model and account" })
    }

    /** On the split the session's recorded engine names the menu, whatever key it spends: a DeepSeek key on OpenCode says OpenCode. */
    @Test fun theRecordedEngineNamesTheMenuWhateverKeyItSpends() {
        ComposerShell.providers = """[{"slug":"deepseek","label":"DeepSeek","runtime":"claude","presetSlug":"deepseek","engines":["claude","opencode","dsh"],
            "models":[{"value":"deepseek-chat","label":"DeepSeek Chat"}]}]"""
        ComposerShell.session = mapOf("engine" to JsonPrimitive("opencode"), "provider" to JsonPrimitive("deepseek"), "model" to JsonPrimitive("deepseek-chat"))
        signIn(); openSession(); openModelMenu()
        compose.onNodeWithTag("composer-engine-title").assertTextEquals("OpenCode")
    }

    @Test fun aCodexSessionSaysCodex() {
        ComposerShell.session = mapOf("provider" to JsonPrimitive("codex"), "model" to JsonPrimitive("gpt-6"))
        signIn(); openSession(); openModelMenu()
        compose.onNodeWithTag("composer-engine-title").assertTextEquals("Codex")
    }
}
