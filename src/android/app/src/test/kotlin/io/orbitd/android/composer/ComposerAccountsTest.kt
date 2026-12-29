package io.orbitd.android.composer

import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/**
 * The account rows of the composer's model menu (OrbitKit SessionProviderChoices.accountChoices, AntigravityAccountsTests'
 * picker case): each of the runner's accounts with its own quota's tightest window — an Antigravity bucket by the share used,
 * in agy's words for it — "env key" for a Default on the runner's own Gemini key, and the capability that moves a session.
 */
class ComposerAccountsTest {
    private fun obj(s: String) = Wire.json.parseToJsonElement(s).jsonObject
    private fun buckets(vararg left: Double) = listOf("gemini-weekly", "gemini-5h", "3p-weekly", "3p-5h").zip(left.toList()).joinToString(",", "[", "]") { (id, rest) ->
        """{"id":"$id","window":"${if (id.endsWith("5h")) "5h" else "weekly"}","remainingFraction":$rest}"""
    }
    private fun runner(authSource: String, defaultAuth: String, defaultBuckets: String?, capabilities: String = "\"antigravity-account-login/v1\"") =
        ComposerCatalog(obj("""{"id":"r","capabilities":[$capabilities],"engines":[{"engine":"antigravity","installed":true,"auth":"yes","authSource":"$authSource",
            "accounts":[{"id":"default","auth":"$defaultAuth"},{"id":"5c2e91a0","name":"Work","auth":"yes"}],
            "planUsage":{"provider":"antigravity"${defaultBuckets?.let { ""","buckets":$it""" }.orEmpty()},
              "accounts":{"5c2e91a0":{"provider":"antigravity","buckets":${buckets(0.61, 0.04, 1.0, 1.0)}}}}}]}"""), emptyList())

    @Test fun theGoogleAccountsAreListedByTheBucketClosestToItsLimit() {
        assertEquals(listOf(AccountChoice("default", "Default", "3p-weekly 2%"), AccountChoice("5c2e91a0", "Work", "gemini-5h 96%", nearLimit = true)),
            runner("google", "yes", buckets(1.0, 1.0, 0.98, 1.0)).accountChoices("antigravity"))
        assertEquals("it runs, on the key: not an account that is signed out",
            listOf(AccountChoice("default", "Default", "env key"), AccountChoice("5c2e91a0", "Work", "gemini-5h 96%", nearLimit = true)),
            runner("env_key", "no", null).accountChoices("antigravity"))
    }

    @Test fun aModelsRowsWeighOnlyTheBucketsItSpends() {
        val catalog = runner("google", "yes", buckets(0.98, 0.94, 0.0, 1.0))
        fun quotas(model: String?) = catalog.accountChoices("antigravity", model).map { it.quota }
        assertEquals(listOf("gemini-5h 6%", "gemini-5h 96%"), quotas("gemini-4-neon"))
        assertEquals(listOf("3p-weekly 100%", "3p-weekly 0%"), quotas("claude-opus-5-5"))
        assertEquals(listOf("3p-weekly 100%", "gemini-5h 96%"), quotas(null))
    }

    @Test fun codexRowsSayTheirTightestWindowAndASignedOutOneIsLeftOut() {
        val catalog = ComposerCatalog(obj("""{"id":"r","engines":[{"engine":"codex","installed":true,"auth":"yes",
            "accounts":[{"id":"default","auth":"yes"},{"id":"1a2b3c4d","name":"Second account","auth":"yes"},{"id":"deadbeef","name":"Expired account","auth":"no"}]}],
            "planUsage":{"codex":{"provider":"codex","primary":{"utilization":23,"windowDurationMins":300},"secondary":{"utilization":40,"windowDurationMins":10080},
              "accounts":{"1a2b3c4d":{"provider":"codex","primary":{"utilization":71,"windowDurationMins":300}}}}}}"""), emptyList())
        assertEquals(listOf(AccountChoice("default", "Default", "Weekly 40%"), AccountChoice("1a2b3c4d", "Second account", "5h 71%")),
            catalog.accountChoices("codex"))
        assertEquals(emptyList<AccountChoice>(), catalog.accountChoices("kimi"))
    }

    /** Kimi Code's accounts are rows too, each by its own tightest window — the month drawn once, so its coding share never
     * names one — and a Kimi session moves on kimi-account-move/v1, never on Codex's. A session's quota is its account's. */
    @Test fun kimiAccountsAreRowsAndMoveOnKimisOwnCapability() {
        fun catalog(capabilities: String) = ComposerCatalog(obj("""{"id":"r","capabilities":[$capabilities],"engines":[{"engine":"kimi","installed":true,"auth":"yes",
            "accounts":[{"id":"default","auth":"yes","kimiRegion":"global"},{"id":"5c2e91a0","name":"Work","auth":"yes","kimiRegion":"mainland-cn"},
              {"id":"deadbeef","name":"Old","auth":"no"}]}],
            "planUsage":{"kimi":{"provider":"kimi","fiveHour":{"utilization":12},"sevenDay":{"utilization":34},"month":{"utilization":8},"monthCode":{"utilization":50},
              "accounts":{"5c2e91a0":{"provider":"kimi","fiveHour":{"utilization":91},"sevenDay":{"utilization":61},"month":{"utilization":22}}}}}}"""), emptyList())
        val kimi = catalog("\"kimi-account-move/v1\"")
        assertEquals(listOf(AccountChoice("default", "Default", "Weekly 34%"), AccountChoice("5c2e91a0", "Work", "5h 91%", nearLimit = true)),
            kimi.accountChoices("kimi"))
        assertTrue(kimi.movesAccounts("kimi"))
        assertFalse("Codex's capability carries no Kimi conversation", catalog("\"codex-account-move/v1\"").movesAccounts("kimi"))
        fun fiveHours(detail: String) = kimi.usage(obj(detail))?.get("fiveHour")?.jsonObject?.get("utilization")?.jsonPrimitive?.int
        assertEquals(91, fiveHours("""{"provider":"kimi","kimiAccount":"5c2e91a0"}"""))
        assertEquals(12, fiveHours("""{"provider":"kimi","kimiAccount":"default"}"""))
        assertNull("Automatic has not chosen the account yet", kimi.usage(obj("""{"provider":"kimi","kimiAccount":"automatic"}""")))
    }

    /** A session moves between Google accounts on a runner that keeps them (antigravity-account-login/v1); Codex's and Claude
     * Code's carry the conversation across (…-account-move/v1). */
    @Test fun aSessionMovesWhereTheRunnerSaysItCan() {
        val google = runner("google", "yes", null)
        assertTrue(google.movesAccounts("antigravity"))
        assertFalse(google.movesAccounts("codex"))
        assertFalse(runner("google", "yes", null, capabilities = "\"codex-account-move/v1\"").movesAccounts("antigravity"))
        assertTrue(runner("google", "yes", null, capabilities = "\"codex-account-move/v1\"").movesAccounts("codex"))
    }

    /** The Provider menu's sign-in group is the runner's accounts of the session's engine (board 4 ④): Claude Code's two here, each
     * with its quota, its sign-in named Default; one account alone names the sign-in after itself. DeepSeek Harness has no sign-in —
     * its group is the account's DeepSeek keys, both of them — and no accounts to pick, whichever key it spends. */
    @Test fun theSignInGroupIsTheEnginesAccountsAndHarnessHasOnlyItsDeepSeekKeys() {
        val catalog = EngineFixture.catalog()
        val claude = catalog.credentials("claude")
        assertEquals(CredentialKind.LOGIN, claude.first().kind)
        assertEquals("Default", claude.first().label)
        assertEquals(listOf("Default", "Work"), catalog.accountChoices("claude").map { it.label })
        assertTrue(catalog.movesAccounts("claude"))
        val single = EngineFixture.catalog(runner = EngineFixture.RUNNER.replace(""",{"id":"5c2e91a0","name":"Work","auth":"yes"}""", ""))
        assertEquals("Default", single.credentials("claude").first().label)
        val named = EngineFixture.catalog(runner = EngineFixture.RUNNER.replace("""{"id":"default","auth":"yes"},""", ""))
        assertEquals("Work", named.credentials("claude").first().label)
        val harness = catalog.credentials("dsh")
        assertEquals(listOf("deepseek", "deepseek-2"), harness.map { it.id })
        assertTrue(harness.all { it.kind == CredentialKind.KEY && it.unavailable == null })
        assertTrue(catalog.accountChoices("dsh").isEmpty())
        // A key's own quota is the key's: never the runner sign-in's, under any engine.
        assertNull(catalog.usage(obj("""{"engine":"dsh","provider":"deepseek"}""")))
    }
}
