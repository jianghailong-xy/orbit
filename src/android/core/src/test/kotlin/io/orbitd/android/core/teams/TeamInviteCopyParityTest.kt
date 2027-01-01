package io.orbitd.android.core.teams

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.net.ApiError
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import kotlin.io.path.readText

/** Why an invitation is refused matches main's English and zh-Hans (`team-invite-copy.fixture.json`). */
class TeamInviteCopyParityTest {

    private val fx: JsonObject by lazy {
        Json.parseToJsonElement(repoFile("src/shared/src/team-invite-copy.fixture.json").readText()).jsonObject
    }

    @Test
    fun theWebPageDrawsRefusalsFromTheCatalog() {
        val web = repoFile("src/web/src/pages/TeamInvitePage.tsx").readText().replace("\\s+".toRegex(), " ")
        for (key in listOf(
            "settings.teamJoinAgainTitle", "settings.teamJoinAgainText", "settings.teamAskHome",
            "settings.teamJoinRefuseOtherTitle", "settings.teamJoinRefuseOtherText",
            "settings.teamJoinRefuseExpiredTitle", "settings.teamJoinRefuseExpiredText",
            "settings.teamJoinRefuseNotFoundTitle", "settings.teamJoinRefuseNotFoundText",
            "settings.teamJoinNotNow", "settings.teamJoinOtherAccount",
        )) assertTrue("TeamInvitePage should draw $key", web.contains("'$key'"))
    }

    @Test
    fun aRefusalSaysWhatTheWebSaysInEnglishAndChinese() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)

        for ((code, status) in listOf(
            "TEAM_INVITE_OTHER_EMAIL" to 403,
            "TEAM_INVITE_EXPIRED" to 410,
            "TEAM_INVITE_NOT_FOUND" to 404,
        )) {
            val block = fx["refusals"]!!.jsonObject[code]!!.jsonObject
            val expectEn = block["en"]!!.jsonObject
            val expectZh = block["zhHans"]!!.jsonObject
            val err = ApiError.parse(status, """{"code":"$code","message":"x"}""".encodeToByteArray())
            val gotEn = TeamAccounts.InviteCopy.refusal(err, en)!!
            val gotZh = TeamAccounts.InviteCopy.refusal(err, zh)!!
            assertEquals(expectEn["title"]!!.jsonPrimitive.content, gotEn.first)
            assertEquals(expectEn["text"]!!.jsonPrimitive.content, gotEn.second)
            assertEquals(expectZh["title"]!!.jsonPrimitive.content, gotZh.first)
            assertEquals(expectZh["text"]!!.jsonPrimitive.content, gotZh.second)
        }
    }

    private fun repoFile(relative: String): Path {
        var dir = Paths.get("").toAbsolutePath()
        for (_i in 0 until 12) {
            val candidate = dir.resolve(relative)
            if (Files.isRegularFile(candidate)) return candidate
            dir = dir.parent ?: break
        }
        error("Could not find $relative above ${Paths.get("").toAbsolutePath()}")
    }
}