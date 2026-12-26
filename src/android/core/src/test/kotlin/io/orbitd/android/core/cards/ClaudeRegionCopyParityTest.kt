package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Settings
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * The Claude region check's words (docs/claude-region-check-contract.md, "Copy of record") share catalog keys across
 * Web (`claudeRegionCopy.ts`), OrbitKit (`ClaudeRegionCopy.swift`), and Android (`ClaudeRegionCopy`), while keeping the
 * shared refusal/stopped sentences (`src/shared/src/claude-region-check.ts`), code (`dto.ts`), and Anthropic's page
 * (`claude-regions.ts`) pinned. A missing file or counterpart is a failure, never a skip.
 */
class ClaudeRegionCopyParityTest {
    private val en = OrbitL10n(UiLanguage.EN)
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .firstOrNull { File(it, WEB).isFile } ?: throw AssertionError("$WEB was not found above ${System.getProperty("user.dir")}")
    private fun source(relative: String) = File(root, relative).also { assertTrue("$relative is missing", it.isFile) }.readText()
    /** The file with every run of whitespace read as one space: where a declaration wraps is a formatting decision; the words are the
     * contract. */
    private fun flat(relative: String) = source(relative).replace(Regex("\\s+"), " ")
    private fun assertSays(said: String, literal: String, file: String) = assertTrue("$file no longer says $literal", said.contains(literal))

    /** Every Kotlin constant, by its web name, shared catalog key, Swift key, and English value. */
    private val constants = listOf(
        Triple("CLAUDE_REGION_SUPPORTED_REGIONS", Settings.claudeRegionSupportedRegions, "OrbitL10n.Settings.claudeRegionSupportedRegions" to ClaudeRegionCopy.CLAUDE_REGION_SUPPORTED_REGIONS),
        Triple("CLAUDE_REGION_USE_ANOTHER_PROVIDER", Settings.claudeRegionUseAnotherProvider, "OrbitL10n.Settings.claudeRegionUseAnotherProvider" to ClaudeRegionCopy.CLAUDE_REGION_USE_ANOTHER_PROVIDER),
        Triple("CLAUDE_REGION_MOVE_TO_ANOTHER_MACHINE", Settings.claudeRegionMoveToAnotherMachine, "OrbitL10n.Settings.claudeRegionMoveToAnotherMachine" to ClaudeRegionCopy.CLAUDE_REGION_MOVE_TO_ANOTHER_MACHINE),
        Triple("CLAUDE_REGION_CHECK_AGAIN", Settings.claudeRegionCheckAgain, "OrbitL10n.Settings.claudeRegionCheckAgain" to ClaudeRegionCopy.CLAUDE_REGION_CHECK_AGAIN),
        Triple("CLAUDE_REGION_ATTENTION", Settings.claudeRegionAttention, "OrbitL10n.Settings.claudeRegionAttention" to ClaudeRegionCopy.CLAUDE_REGION_ATTENTION),
        Triple("CLAUDE_REGION_NOT_SUPPORTED", Settings.claudeRegionNotSupported, "OrbitL10n.Settings.claudeRegionNotSupported" to ClaudeRegionCopy.CLAUDE_REGION_NOT_SUPPORTED),
        Triple("CLAUDE_REGION_CHECK_FAILED", Settings.claudeRegionCheckFailed, "OrbitL10n.Settings.claudeRegionCheckFailed" to ClaudeRegionCopy.CLAUDE_REGION_CHECK_FAILED),
    )

    /** Every Kotlin template by its web name, shared catalog key, and Swift key. */
    private val templates = listOf(
        Triple("claudeRegionCantUseAnthropicOn", Settings.claudeRegionCantUseOn, "OrbitL10n.Settings.claudeRegionCantUseOn"),
        Triple("anthropicUnavailableOn", Settings.claudeRegionAnthropicUnavailableOn, "OrbitL10n.Settings.claudeRegionAnthropicUnavailableOn"),
        Triple("claudeRegionMachineNote", Settings.claudeRegionMachineNote, "OrbitL10n.Settings.claudeRegionMachineNote"),
        Triple("claudeRegionAttentionDetail", Settings.claudeRegionAttentionDetail, "OrbitL10n.Settings.claudeRegionAttentionDetail"),
    )

    /** The web's declarations this app has no surface for: a grouped Claude Code head counting its accounts (the phone's row says Region
     * not supported and nothing else, board 03), and the new-session hero's Details link — Android's new session has no hero line; its
     * engine list says the reason, and the row opens the machine's Claude Code page. */
    private val webOnly = setOf("claudeRegionAccounts", "CLAUDE_REGION_DETAILS")

    @Test fun everyConstantIsTheWebsAndTheSwifts() {
        val web = flat(WEB)
        val swift = flat(SWIFT)
        for ((name, key, swiftAndValue) in constants) {
            val (swiftKey, value) = swiftAndValue
            assertSays(web, "export const $name = englishTranslator.t('$key');", WEB)
            assertSays(swift, swiftKey, SWIFT)
            assertEquals(en.t(key), value)
            assertTrue("zh-Hans $key is blank", zh.t(key).isNotBlank())
        }
        // The code and Anthropic's page are Swift's too.
        assertSays(swift, "public static let CLAUDE_REGION_UNSUPPORTED = \"${ClaudeRegionCopy.CLAUDE_REGION_UNSUPPORTED}\"", SWIFT)
        assertSays(swift, "public static let CLAUDE_REGION_SUPPORTED_REGIONS_URL = \"${ClaudeRegionCopy.CLAUDE_REGION_SUPPORTED_REGIONS_URL}\"", SWIFT)
    }

    @Test fun everyTemplateIsTheWebsWholeSentenceAndTheSwifts() {
        val web = flat(WEB)
        val swift = flat(SWIFT)
        for ((_, key, swiftKey) in templates) {
            assertSays(web, "'$key'", WEB)
            assertSays(swift, swiftKey, SWIFT)
        }
        assertEquals(en.t(Settings.claudeRegionCantUseOn, mapOf("machine" to "Mac")), ClaudeRegionCopy.claudeRegionCantUseAnthropicOn("Mac"))
        assertEquals(en.t(Settings.claudeRegionAnthropicUnavailableOn, mapOf("machine" to "Mac")), ClaudeRegionCopy.anthropicUnavailableOn("Mac"))
        assertEquals(en.t(Settings.claudeRegionMachineNote, mapOf("region" to "CN")), ClaudeRegionCopy.claudeRegionMachineNote("CN"))
        assertEquals(en.t(Settings.claudeRegionAttentionDetail, mapOf("region" to "CN")), ClaudeRegionCopy.claudeRegionAttentionDetail("CN"))
        assertTrue(ClaudeRegionCopy.claudeRegionCantUseAnthropicOn("Mac", zh).isNotBlank())
        assertTrue(ClaudeRegionCopy.anthropicUnavailableOn("Mac", zh).isNotBlank())
        assertTrue(ClaudeRegionCopy.claudeRegionMachineNote("CN", zh).isNotBlank())
        assertTrue(ClaudeRegionCopy.claudeRegionAttentionDetail("CN", zh).isNotBlank())
    }

    /** The subject and the check line hold more than holes, so each piece is asserted as the web writes it, and the Kotlin sentence rebuilt
     * from those pieces. */
    @Test fun theSubjectAndTheCheckLineAreTheWebs() {
        val web = flat(WEB)
        assertSays(web, "export const claudeRegionSubject = (code: string | null): string => " +
            "code ? `\${CLAUDE_REGION_UNSUPPORTED} · \${code}` : CLAUDE_REGION_UNSUPPORTED;", WEB)
        assertEquals("CLAUDE_REGION_UNSUPPORTED · CN", ClaudeRegionCopy.claudeRegionSubject("CN"))
        assertEquals("CLAUDE_REGION_UNSUPPORTED", ClaudeRegionCopy.claudeRegionSubject(null))
        assertSays(web, "viaProxy ? 'settings.claudeRegionCheckedProxy' : 'settings.claudeRegionCheckedNoProxy'", WEB)
        for ((viaProxy, words) in listOf(true to "through a proxy", false to "no proxy")) {
            assertEquals("Checked \${when} · Claude’s connection: \${region} ($words)",
                ClaudeRegionCopy.claudeRegionChecked("\${when}", "\${region}", viaProxy))
            assertTrue(ClaudeRegionCopy.claudeRegionChecked("14:30", "CN", viaProxy, zh).isNotBlank())
        }
        val swift = flat(SWIFT)
        assertSays(swift, "OrbitL10n.Settings.claudeRegionCheckedProxy", SWIFT)
        assertSays(swift, "OrbitL10n.Settings.claudeRegionCheckedNoProxy", SWIFT)
    }

    /** The card's body is the refusal sentence behind its code: the web slices it off the shared writer, so the Kotlin sentence is held to
     * that writer's template. */
    @Test fun theBodyIsTheSharedRefusalWithoutItsCode() {
        val web = flat(WEB)
        assertSays(web, "'settings.claudeRegionConnectionIsIn'", WEB)
        assertSays(web, "claudeRegionRefusedError(machine, region).slice(`\${CLAUDE_REGION_UNSUPPORTED}: `.length);", WEB)
        assertSays(flat(SHARED_RULES), "return `\${CLAUDE_REGION_UNSUPPORTED}: " +
            ClaudeRegionCopy.claudeRegionConnectionIsIn("\${machine}", "\${region}") + "`;", SHARED_RULES)
        assertSays(flat(SWIFT), "OrbitL10n.Settings.claudeRegionConnectionIsIn", SWIFT)
        assertTrue(ClaudeRegionCopy.claudeRegionConnectionIsIn("Mac", "CN", zh).isNotBlank())
    }

    /** The transcript reads a stopped turn by the whole shape of the shared stopped sentence. */
    @Test fun theStoppedSentenceIsTheSharedOne() {
        val code = ClaudeRegionCopy.CLAUDE_REGION_UNSUPPORTED
        val sentence = ClaudeRegion.STOPPED_LEAD + "\${machine}" + ClaudeRegion.STOPPED_MIDDLE + "\${region}" + ClaudeRegion.STOPPED_TAIL
        assertSays(flat(SHARED_RULES), "return `" + sentence.replace(code, "\${$code}") + "`;", SHARED_RULES)
    }

    /** The code, Anthropic's page and the Anthropic preset are the shared constants. */
    @Test fun theCodeThePageAndThePresetAreTheShared() {
        assertSays(flat(DTO), "export const CLAUDE_REGION_UNSUPPORTED = '${ClaudeRegionCopy.CLAUDE_REGION_UNSUPPORTED}';", DTO)
        assertSays(flat(WEB), "export const CLAUDE_REGION_SUPPORTED_REGIONS_URL = CLAUDE_REGIONS_SOURCE_URL;", WEB)
        assertSays(flat(SHARED_LIST), "export const CLAUDE_REGIONS_SOURCE_URL = '${ClaudeRegionCopy.CLAUDE_REGION_SUPPORTED_REGIONS_URL}';", SHARED_LIST)
        assertSays(flat(SHARED_RULES), "const ANTHROPIC_PRESET = '${ClaudeRegion.ANTHROPIC_PRESET}';", SHARED_RULES)
    }

    /** The card's feet are the web card's own, and OrbitKit's. */
    @Test fun theCardsFeetAreTheWebCardsAndTheSwifts() {
        val card = flat(WEB_CARD)
        // Every client says them through the catalog: the same key, its English as it always read, and its own Chinese.
        assertSays(card, "waitingFoot: t('${Projects.runnerNeverWaitingFoot}'),", WEB_CARD)
        assertSays(card, "endedFoot: t('${Projects.runnerNeverEndedFoot}'),", WEB_CARD)
        assertEquals(Projects.runnerNeverWaitingFoot, SessionRunStart.waitingFoot)
        assertEquals(Projects.runnerNeverEndedFoot, SessionRunStart.endedFoot)
        assertEquals("No engine ran · your message is still here", en.t(SessionRunStart.waitingFoot))
        assertEquals("Ended · no engine ran · 0 turns", en.t(SessionRunStart.endedFoot))
        assertNotEquals(en.t(SessionRunStart.waitingFoot), zh.t(SessionRunStart.waitingFoot))
        assertNotEquals(en.t(SessionRunStart.endedFoot), zh.t(SessionRunStart.endedFoot))
        val swift = flat(SWIFT_CARD)
        assertSays(swift, "static let waitingFoot = OrbitL10n.Projects.${SessionRunStart.waitingFoot.removePrefix("projects.")}", SWIFT_CARD)
        assertSays(swift, "static let endedFoot = OrbitL10n.Projects.${SessionRunStart.endedFoot.removePrefix("projects.")}", SWIFT_CARD)
    }

    /** A runner page's buttons are title case: its Check Again is the web's words, capitalized — OrbitKit's own. */
    @Test fun theRunnerPagesCheckAgainIsTheWebsInTitleCase() {
        assertEquals(ClaudeRegionCopy.CLAUDE_REGION_CHECK_AGAIN.split(" ").joinToString(" ") { it.replaceFirstChar(Char::uppercase) },
            ClaudeRegionCopy.CLAUDE_REGION_CHECK_AGAIN_TITLE)
        assertSays(flat(SWIFT), "OrbitL10n.Settings.claudeRegionCheckAgainTitle", SWIFT)
        assertTrue(zh.t(Settings.claudeRegionCheckAgainTitle).isNotBlank())
    }

    /** Every word the web file exports is either here or named as the web's alone, and every word here is held above: a sentence added at
     * one end and not the other fails. */
    @Test fun everyWebDeclarationIsPortedOrNamedWebOnly() {
        val names = Regex("^export const (\\w+)", RegexOption.MULTILINE).findAll(source(WEB)).map { it.groupValues[1] }.toList()
        val constantNames = constants.map { it.first }.toSet()
        val templateNames = templates.map { it.first }.toSet()
        val ported = constantNames + templateNames +
            setOf("CLAUDE_REGION_SUPPORTED_REGIONS_URL", "claudeRegionConnectionIsIn", "claudeRegionSubject", "claudeRegionChecked")
        assertTrue("no declarations read from $WEB", names.isNotEmpty())
        for (name in names) assertTrue("$WEB declares $name, which ClaudeRegionCopy neither ports nor names web-only", name in ported || name in webOnly)
        assertTrue("a web-only name the web no longer declares: ${webOnly - names.toSet()}", names.containsAll(webOnly))
        // Kotlin's own: the constants above, the code (dto.ts), Anthropic's page and the runner page's title-case press (Swift's).
        val declared = ClaudeRegionCopy::class.java.declaredFields.filter { it.type == String::class.java }.map { it.name }.toSet()
        assertEquals(constantNames + setOf("CLAUDE_REGION_UNSUPPORTED", "CLAUDE_REGION_SUPPORTED_REGIONS_URL", "CLAUDE_REGION_CHECK_AGAIN_TITLE"), declared)
    }

    private companion object {
        const val WEB = "src/web/src/lib/claudeRegionCopy.ts"
        const val WEB_CARD = "src/web/src/components/RunNeverStartedCard.tsx"
        const val SWIFT = "src/macos/OrbitKit/Sources/OrbitKit/App/ClaudeRegionCopy.swift"
        const val SWIFT_CARD = "src/macos/OrbitKit/Sources/OrbitKit/App/SessionRunStart.swift"
        const val SHARED_RULES = "src/shared/src/claude-region-check.ts"
        const val SHARED_LIST = "src/shared/src/claude-regions.ts"
        const val DTO = "src/shared/src/dto.ts"
    }
}
