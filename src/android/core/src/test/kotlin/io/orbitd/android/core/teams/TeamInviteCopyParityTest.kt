package io.orbitd.android.core.teams

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Settings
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

/** Invitation copy on Android matches main's English and zh-Hans (`team-invite-copy.fixture.json`). */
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
    fun inviteCopySaysWhatMainSaidInEnglishAndChinese() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val sheetEn = fx["sheet"]!!.jsonObject["en"]!!.jsonObject
        val sheetZh = fx["sheet"]!!.jsonObject["zhHans"]!!.jsonObject
        val email = fx["sampleEmail"]!!.jsonPrimitive.content
        val team = fx["sampleTeam"]!!.jsonPrimitive.content

        assertEquals(sheetEn["title"]!!.jsonPrimitive.content, TeamAccounts.InviteCopy.title(en))
        assertEquals(sheetZh["title"]!!.jsonPrimitive.content, TeamAccounts.InviteCopy.title(zh))

        assertEquals(sheetEn["body"]!!.jsonPrimitive.content, TeamAccounts.InviteCopy.body(null, en))
        assertEquals(sheetZh["body"]!!.jsonPrimitive.content, TeamAccounts.InviteCopy.body(null, zh))

        val signedEn = "You are signed in as $email. " + sheetEn["body"]!!.jsonPrimitive.content
        assertEquals(signedEn, TeamAccounts.InviteCopy.body(email, en))
        val signedZh = zh.t(Settings.teamInviteSheetSignedIn, mapOf("email" to email)) + " " +
            sheetZh["body"]!!.jsonPrimitive.content
        assertEquals(signedZh, TeamAccounts.InviteCopy.body(email, zh))

        assertEquals(sheetEn["join"]!!.jsonPrimitive.content, TeamAccounts.InviteCopy.join(en))
        assertEquals(sheetZh["join"]!!.jsonPrimitive.content, TeamAccounts.InviteCopy.join(zh))
        assertEquals(sheetEn["notNow"]!!.jsonPrimitive.content, TeamAccounts.InviteCopy.notNow(en))
        assertEquals(sheetZh["notNow"]!!.jsonPrimitive.content, TeamAccounts.InviteCopy.notNow(zh))
        assertEquals(sheetEn["signIn"]!!.jsonPrimitive.content, TeamAccounts.InviteCopy.signIn(en))
        assertEquals(sheetZh["signIn"]!!.jsonPrimitive.content, TeamAccounts.InviteCopy.signIn(zh))
        assertEquals(sheetEn["useAnotherAccount"]!!.jsonPrimitive.content, TeamAccounts.InviteCopy.useAnotherAccount(en))
        assertEquals(sheetZh["useAnotherAccount"]!!.jsonPrimitive.content, TeamAccounts.InviteCopy.useAnotherAccount(zh))
        assertEquals(sheetEn["joined"]!!.jsonPrimitive.content, TeamAccounts.InviteCopy.joined(team, en))
        assertEquals(sheetZh["joined"]!!.jsonPrimitive.content, TeamAccounts.InviteCopy.joined(team, zh))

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