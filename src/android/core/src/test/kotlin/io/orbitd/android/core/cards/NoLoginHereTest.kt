package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

/** The server's sentences for a run that waits for a member's sign-in, said in the reader's language. */
class NoLoginHereTest {
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)
    private val rule = "Not signed in to Claude Code on this runner. A session runs only on a login of the member who asked for it, "
    /** As apiserver providers/runner-logins.ts stores each, whether signing in ends it, and how it reads in Chinese. */
    private val sentences = listOf(
        Triple(rule + "never on another member's. It starts once they sign in on the runner's page, or with one of the team's keys.", true,
            "未在此运行器上登录 Claude Code。会话只使用其发起成员的登录，绝不使用其他成员的登录。该成员在运行器页面登录后，会话就会开始；也可以使用团队的密钥启动。"),
        Triple(rule + "and nobody asked for this one. It starts with one of the team's keys.", false,
            "未在此运行器上登录 Claude Code。会话只使用其发起成员的登录，而此会话没有发起成员。使用团队的密钥即可启动。"),
        Triple(rule + "and this runner is another member's own. It starts with one of the team's keys, or on another machine.", false,
            "未在此运行器上登录 Claude Code。会话只使用其发起成员的登录，而此运行器属于另一位成员。使用团队的密钥或换一台机器即可启动。"),
    )
    private fun held(error: String) = JsonObject(mapOf("status" to JsonPrimitive("PENDING"), "error" to JsonPrimitive(error), "requestedById" to JsonPrimitive("u1")))

    @Test fun eachSentenceIsReadBackAndSaidInTheReadersLanguage() {
        for ((stored, signInHelps, chinese) in sentences) {
            val card = SessionRunStart.card(held(stored), readerId = "u1", engine = "claude", l10n = zh)!!
            assertEquals("正在等待登录" to chinese, card.title to card.body)
            assertEquals(stored, if (signInHelps) listOf(zh.t(Projects.runnerNeverOpenRunner)) else emptyList<String>(),
                card.actions.map { it.label })
            assertEquals("English is the server's own words", stored, SessionRunStart.card(held(stored), readerId = "u1", engine = "claude")!!.body)
        }
    }

    @Test fun aWordingThisBuildDoesNotKnowIsDrawnAsItWasSent() {
        val later = rule + "and a later server says why."
        assertNull(NoLoginHere.of(later))
        assertEquals(later, SessionRunStart.card(held(later), readerId = "u1", engine = "claude", l10n = zh)!!.body)
    }

    @Test fun aProviderLeftOutForASignInSaysSoInTheReadersLanguage() {
        val sent = "whoever asked for this work is not signed in to claude on build on mini"
        assertEquals("发起此工作的人未在 build on mini 上登录 claude", NoLoginHere.routeReason(sent, zh))
        assertEquals(sent, NoLoginHere.routeReason(sent, OrbitL10n(UiLanguage.EN)))
        for (other in listOf("quota used up", "whoever asked for this work is not signed in to claude", ""))
            assertEquals(other, NoLoginHere.routeReason(other, zh))
    }
}
