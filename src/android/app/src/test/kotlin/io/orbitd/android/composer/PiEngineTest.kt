package io.orbitd.android.composer

import androidx.compose.ui.graphics.vector.PathParser
import io.orbitd.android.composer.ProviderEngines.Credential
import io.orbitd.android.management.AccountHealthBlock
import io.orbitd.android.management.RunnerCopy
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.management.WorkspaceEffort
import io.orbitd.android.reader.SteerDelivery
import io.orbitd.android.reader.SubagentBlock
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * PI (`pi`), the ninth engine: 1:1 parity with `@orbit/shared` (`pi-engine.spec.ts`,
 * `permissionSemantics.ts`, `providerTransport.ts`, `enums.ts`), plus Android composer,
 * runner page, workspace effort, account health, subagent short name, and mid-turn steer gating.
 */
class PiEngineTest {
    private fun obj(json: String) = Json.parseToJsonElement(json).jsonObject
    private fun key(
        runtime: String?,
        presetSlug: String?,
        baseUrl: String,
        subscriptionToken: Boolean = false,
    ) = Credential.Key(runtime, presetSlug, baseUrl, subscriptionToken)

    private fun shared(file: String): String {
        val found = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .map { File(it, "src/shared/src/$file") }
            .firstOrNull { it.isFile }
        assertNotNull("src/shared/src/$file was not found above the test's working directory", found)
        return found!!.readText()
    }

    // 1. pi-engine.spec.ts: registers PI as the ninth engine with display name PI
    @Test fun registersPiAsNinthEngineWithDisplayNamePi() {
        assertEquals("pi", ProviderEngines.PI)
        assertEquals(ProviderEngines.PI, ProviderEngines.ALL_ENGINES.last())
        assertEquals(9, ProviderEngines.ALL_ENGINES.size)
        assertEquals("Pi", ProviderEngines.ENGINE_CLI_NAMES[ProviderEngines.PI])
        assertTrue(ProviderEngines.isEngine("pi"))
        for (bad in listOf("PI", "Pi", "pi-cli", "pi-coding-agent", " pi")) {
            assertFalse(bad, ProviderEngines.isEngine(bad))
        }
        assertTrue(ProviderEngines.androidShowsEngine(ProviderEngines.PI, null))
        assertTrue(ProviderEngines.androidShowsEngine(ProviderEngines.PI, emptyList()))
    }

    // 2. pi-engine.spec.ts: supports runner-local ~/.pi/agent config and all 4 model-API BYOK dialects
    // while excluding cursor and sk-ant-oat
    @Test fun supportsRunnerLocalPiConfigAndAll4ModelApiByokDialectsExcludingCursorAndSubToken() {
        val own = Credential.Pi
        assertEquals(listOf(ProviderEngines.PI), ProviderEngines.credentialEngines(own))
        assertEquals(ProviderEngines.PI, ProviderEngines.defaultEngineOf(own))
        assertTrue(ProviderEngines.isEngineCompatible(ProviderEngines.PI, own))
        assertFalse(ProviderEngines.isEngineCompatible(ProviderEngines.OPENCODE, own))

        val compatibleKeys = listOf(
            key("claude", "anthropic", "https://api.anthropic.com") to ProviderEngines.CLAUDE,
            key("claude", "deepseek", "https://api.deepseek.com/anthropic") to ProviderEngines.CLAUDE,
            key("codex", "openai", "https://api.openai.com/v1") to ProviderEngines.CODEX,
            key("grok", "xai", "https://api.x.ai/v1") to ProviderEngines.GROK,
            key("kimi", "moonshot", "https://api.moonshot.ai/v1") to ProviderEngines.KIMI,
            key("antigravity", "gemini", "https://generativelanguage.googleapis.com") to ProviderEngines.ANTIGRAVITY,
            key("dsh", "deepseek-harness", "https://api.deepseek.com/anthropic") to ProviderEngines.DSH,
        )
        for ((credential, expectedDefault) in compatibleKeys) {
            assertTrue("$credential", ProviderEngines.PI in ProviderEngines.credentialEngines(credential))
            assertEquals("$credential", expectedDefault, ProviderEngines.defaultEngineOf(credential))
            assertTrue("$credential", ProviderEngines.isEngineCompatible(ProviderEngines.PI, credential))
        }

        val cursorKey = key("cursor", "cursor-api", "https://api2.cursor.sh")
        val subToken = key("claude", "anthropic", "https://api.anthropic.com", true)
        assertEquals(listOf(ProviderEngines.CURSOR), ProviderEngines.credentialEngines(cursorKey))
        assertFalse(ProviderEngines.isEngineCompatible(ProviderEngines.PI, cursorKey))
        assertEquals(listOf(ProviderEngines.CLAUDE), ProviderEngines.credentialEngines(subToken))
        assertFalse(ProviderEngines.isEngineCompatible(ProviderEngines.PI, subToken))

        // Runner sign-ins, pools, and OpenCode config never run PI.
        assertFalse(ProviderEngines.isEngineCompatible(ProviderEngines.PI, Credential.Login("claude")))
        assertFalse(ProviderEngines.isEngineCompatible(ProviderEngines.PI, Credential.Pool(ProviderEngines.CODEX)))
        assertFalse(ProviderEngines.isEngineCompatible(ProviderEngines.PI, Credential.OpenCode))
    }

    // 3. pi-engine.spec.ts: enforces all 6 permission modes, avoids Claude root refusal,
    // and describes Orbit sandbox + routine classifier in Auto
    @Test fun enforcesAll6PermissionModesAvoidsClaudeRootRefusalAndDescribesSandboxInAuto() {
        assertEquals(
            listOf("default", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"),
            ProviderEngines.PI_PERMISSION_MODES,
        )
        assertEquals(PermissionSemanticsTable.SUPPORT_FULL, PermissionSemanticsTable.runtimeApprovalSupport(ProviderEngines.PI))
        assertTrue(PermissionSemanticsTable.autoAvailable(ProviderEngines.PI, "any-model"))

        // Bypass runs cleanly on root runners without falling into Claude Code's root refusal.
        for (runsAsRoot in listOf(null, false, true)) {
            val bypass = PermissionSemanticsTable.derivePermissionSemantics(
                ProviderEngines.PI,
                "bypassPermissions",
                "claude-opus-5",
                runsAsRoot,
            )
            assertEquals(
                PermissionSemanticsTable.Semantics(
                    mode = "bypassPermissions",
                    unapproved = "allow",
                    approvalSupport = "full",
                    honored = true,
                ),
                bypass,
            )
        }

        val auto = PermissionSemanticsTable.derivePermissionSemantics(
            ProviderEngines.PI,
            "auto",
            "claude-opus-5",
            true,
        )
        assertEquals("auto", auto.mode)
        assertEquals("allow", auto.unapproved)
        assertEquals("full", auto.approvalSupport)
        assertTrue(auto.honored)
        assertTrue(auto.note!!.contains("sandbox", ignoreCase = true))
        assertTrue(auto.note!!.contains("routine classifier", ignoreCase = true))
        assertTrue(auto.note!!.contains("approval card", ignoreCase = true))

        val defaultSem = PermissionSemanticsTable.derivePermissionSemantics(ProviderEngines.PI, "default")
        assertEquals("ask", defaultSem.unapproved)
        assertEquals("full", defaultSem.approvalSupport)
        assertTrue(defaultSem.honored)

        val acceptEditsSem = PermissionSemanticsTable.derivePermissionSemantics(ProviderEngines.PI, "acceptEdits")
        assertEquals("ask", acceptEditsSem.unapproved)
        assertEquals("full", acceptEditsSem.approvalSupport)
        assertTrue(acceptEditsSem.honored)

        val planSem = PermissionSemanticsTable.derivePermissionSemantics(ProviderEngines.PI, "plan")
        assertEquals("deny", planSem.unapproved)
        assertEquals("full", planSem.approvalSupport)
        assertTrue(planSem.honored)

        val dontAskSem = PermissionSemanticsTable.derivePermissionSemantics(ProviderEngines.PI, "dontAsk")
        assertEquals("deny", dontAskSem.unapproved)
        assertEquals("full", dontAskSem.approvalSupport)
        assertTrue(dontAskSem.honored)

        val invalid = PermissionSemanticsTable.derivePermissionSemantics(ProviderEngines.PI, "not-a-mode")
        assertEquals("deny", invalid.unapproved)
        assertEquals("full", invalid.approvalSupport)
        assertFalse(invalid.honored)
        assertTrue(invalid.shortNote!!.contains("unsupported on Pi"))
    }

    // 4. pi-engine.spec.ts & providerTransport.spec.ts: uses resident json-rpc transport with SESSION_PI_STEER_V1 gating
    @Test fun usesResidentJsonRpcTransportWithSessionPiSteerV1Gating() {
        assertEquals("json-rpc", ProviderTransport.PROVIDER_TRANSPORTS[ProviderEngines.PI])
        assertEquals("session-pi-steer-v1", ProviderTransport.SESSION_PI_STEER_V1)
        assertTrue(ProviderTransport.runtimeTakesMidTurnSteer(ProviderEngines.PI))
        assertTrue(SteerDelivery.runtimeTakesMidTurnSteer(ProviderEngines.PI))

        assertFalse(ProviderTransport.supportsMidTurnSteer(ProviderEngines.PI))
        assertFalse(ProviderTransport.supportsMidTurnSteer(ProviderEngines.PI, emptyList()))
        assertFalse(ProviderTransport.supportsMidTurnSteer(ProviderEngines.PI, listOf(ProviderTransport.SESSION_CODEX_STEER_V1)))
        assertTrue(ProviderTransport.supportsMidTurnSteer(ProviderEngines.PI, listOf(ProviderTransport.SESSION_PI_STEER_V1)))
        assertTrue(
            ProviderTransport.supportsMidTurnSteer(
                ProviderEngines.PI,
                listOf(" ${ProviderTransport.SESSION_PI_STEER_V1.uppercase()} "),
            ),
        )

        val routing = listOf(ProviderTransport.SESSION_CURRENT_WORK_ROUTING_V1)
        assertFalse(ProviderTransport.supportsTargetBoundCurrentWorkSteer(ProviderEngines.PI, routing))
        assertTrue(
            ProviderTransport.supportsTargetBoundCurrentWorkSteer(
                ProviderEngines.PI,
                routing + ProviderTransport.SESSION_PI_STEER_V1,
            ),
        )
        assertFalse(ProviderTransport.supportsSteerWithdraw(ProviderEngines.PI, listOf(ProviderTransport.SESSION_PI_STEER_V1)))
    }

    // 5. Shared source read-back for providerTransport.ts
    @Test fun providerTransportsMatchSharedModule() {
        val source = shared("providerTransport.ts")
        val enums = mapOf(
            "CLAUDE" to "claude",
            "CODEX" to "codex",
            "KIMI" to "kimi",
            "DSH" to "dsh",
            "CURSOR" to "cursor",
            "GROK" to "grok",
            "PI" to "pi",
            "OPENCODE" to "opencode",
            "ANTIGRAVITY" to "antigravity",
        )
        val block = Regex("PROVIDER_TRANSPORTS: Record<AgentProvider, ProviderTransport> = \\{(.*?)};", RegexOption.DOT_MATCHES_ALL)
            .find(source)!!.groupValues[1]
        val parsed = Regex("\\[AgentProvider\\.(\\w+)]: '([^']+)'").findAll(block)
            .associate { enums.getValue(it.groupValues[1]) to it.groupValues[2] }
        assertEquals(parsed, ProviderTransport.PROVIDER_TRANSPORTS)
        assertTrue(source.contains("export const SESSION_PI_STEER_V1 = '${ProviderTransport.SESSION_PI_STEER_V1}';"))
    }

    // Pi's own config with no credential (web `piEngine.test.ts`, iOS `PiEngineTests`): its row says so and fixes on Pi's
    // page, the pick lands on a key instead, and Pi's page says the same.
    @Test fun piOwnConfigWithNoKeyIsListedWithTheReasonAndLandsOnAKey() {
        val keyless = """{"engine":"pi","installed":true,"auth":"unknown","piNoKey":true}"""
        val runner = obj("""{"id":"r-pi","name":"pi-box","online":true,"status":"ONLINE","capabilities":["provider:pi"],"engines":[$keyless]}""")
        val deepseekKey = obj(
            """{"slug":"deepseek","label":"DeepSeek","runtime":"claude","presetSlug":"deepseek",
            "defaultModel":"deepseek-flash","engines":["claude","opencode","dsh","pi"],"enabled":true,
            "models":[{"value":"deepseek-flash","label":"DeepSeek V4.1 Flash"}]}"""
        )
        val pi = ComposerCatalog(runner, listOf(deepseekKey)).engines().single { it.engine == ProviderEngines.PI }
        val own = pi.providers.first()
        assertEquals(EngineCopy.PI_NO_KEY, own.unavailable)
        assertEquals(ProviderEngines.PI, own.fixEngine)
        assertNull(pi.providers.single { it.id == "deepseek" }.unavailable)
        assertEquals("deepseek", pi.landing?.id)
        assertNull(pi.unavailable)

        val health = RunnerPage.engines(runner).single { it.text("engine") == ProviderEngines.PI }
        assertEquals(RunnerCopy.NO_PROVIDER_KEY to "muted", RunnerPage.engineStatus(health, runner))
    }

    // 6. Android composer, runner page, workspace effort, account health, and subagent UI integration
    @Test fun composerRunnerAndWorkspaceSupportPiEngine() {
        val claude = """{"engine":"claude","installed":true,"auth":"yes"}"""
        val piReady = """{"engine":"pi","installed":true,"auth":"yes","version":"0.1.0"}"""
        val piMissing = """{"engine":"pi","installed":false,"auth":"unknown"}"""
        val runner = obj(
            """{"id":"r-pi","name":"pi-box","displayName":"pi-box","online":true,"status":"ONLINE",
            "runsAsRoot":true,"capabilities":["provider:pi"],
            "engines":[$claude,$piReady],
            "modelCatalog":{"pi":[{"value":"custom-local/local-model","label":"Local Model","reasoningLevels":["off","medium","high"]}]},
            "runtimeDefaultModels":{"pi":"custom-local/local-model"}}"""
        )
        val deepseekKey = obj(
            """{"slug":"deepseek","label":"DeepSeek","runtime":"claude","presetSlug":"deepseek",
            "defaultModel":"deepseek-flash","engines":["claude","opencode","dsh","pi"],"enabled":true,
            "models":[{"value":"deepseek-flash","label":"DeepSeek V4.1 Flash"}]}"""
        )

        val catalog = ComposerCatalog(runner, listOf(deepseekKey))
        val pi = catalog.engines().single { it.engine == ProviderEngines.PI }
        assertEquals("Pi", pi.label)
        assertNull(pi.unavailable)
        assertEquals("pi", pi.landing?.id)
        assertEquals(
            listOf("pi" to CredentialKind.PI, "deepseek" to CredentialKind.KEY),
            pi.providers.map { it.id to it.kind },
        )
        assertEquals("Pi's own config", pi.providers.first().label)
        assertEquals("~/.pi/agent", pi.providers.first().detail)

        assertEquals("custom-local/local-model", catalog.defaultModel(ProviderEngines.PI, ProviderEngines.PI))
        assertEquals("deepseek-flash", catalog.defaultModel(ProviderEngines.PI, "deepseek"))
        assertEquals(listOf("off", "medium", "high"), catalog.efforts(ProviderEngines.PI, ProviderEngines.PI, "custom-local/local-model"))

        // All 6 permission modes stay available for PI even on a root runner.
        assertEquals(
            ProviderEngines.PI_PERMISSION_MODES.toSet(),
            catalog.permissions(ProviderEngines.PI, ProviderEngines.PI, "custom-local/local-model").toSet(),
        )
        assertTrue("bypassPermissions" in catalog.permissions(ProviderEngines.PI, ProviderEngines.PI, "custom-local/local-model"))

        // Runner page & workspace effort & display helpers
        assertEquals("Pi", RunnerPage.engineName(ProviderEngines.PI))
        assertFalse(RunnerPage.isLoginEngine(ProviderEngines.PI))
        assertTrue(ProviderEngines.PI in RunnerPage.engineOrder)

        val readyHealth = RunnerPage.engines(runner).single { it.text("engine") == ProviderEngines.PI }
        assertEquals(RunnerCopy.SIGNED_IN to "ok", RunnerPage.engineStatus(readyHealth, runner))

        val missingRunner = obj("""{"id":"r-pi-m","engines":[$claude,$piMissing]}""")
        val missingHealth = RunnerPage.engines(missingRunner).single { it.text("engine") == ProviderEngines.PI }
        assertEquals(RunnerCopy.NOT_INSTALLED to "muted", RunnerPage.engineStatus(missingHealth, missingRunner))

        assertEquals(listOf("", "off", "medium", "high"), WorkspaceEffort.options(ProviderEngines.PI, runner))
        assertEquals("Pi", SubagentBlock.shortName(ProviderEngines.PI))
        assertEquals(
            "Needs action · Pi said \"bad key\"",
            AccountHealthBlock.text(
                AccountHealthBlock("b1", "r1", ProviderEngines.PI, null, null, null, "", "AUTH_FAILED", "bad key", 0, null, null, false, null),
            ),
        )
    }

    // Pi wears its own official mark (pi.dev/favicon.svg) on #111111, the same path iOS draws, not the neutral "P" tile.
    @Test fun piResolvesToPisOfficialMark() {
        assertEquals(AgentBrand.PI, AgentBrand.of("pi"))
        assertEquals(AgentBrand.PI, AgentBrand.of("Pi"))
        assertEquals(0xFF111111, AgentBrand.PI.from)
        assertEquals(0xFF111111, AgentBrand.PI.to)
        val mark = AgentBrand.PI.mark!!
        // The favicon's three subpaths (560-unit viewBox) scaled by 0.0375 and inset 1.5.
        assertEquals(3, mark.count { it == 'Z' })
        assertTrue(mark.startsWith("M17.25 12 L12 12 L12 6.75 L1.5 6.75 L1.5 1.5 L17.25 1.5 L17.25 12 Z"))
        assertTrue(PathParser().parsePathString(mark).toNodes().isNotEmpty())
        val swift = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .map { File(it, "src/macos/OrbitApp/Sources/OrbitApp/Views/BrandMarks.swift") }
            .first { it.isFile }.readText()
        assertTrue("iOS draws the same Pi mark", swift.contains("static let piMark = \"$mark\""))
    }
}
