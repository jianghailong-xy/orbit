package io.orbitd.android.core.teams

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.net.ApiError
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import kotlin.io.path.readText

/** Invitation copy on Android matches the shared catalog and the web page (docs/mocks/team-accounts ㉓ and ㉔). */
class TeamInviteCopyParityTest {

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
    fun inviteCopyReadsTheCatalogInEnglishAndChinese() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        assertEquals(en.t(Settings.teamInviteSheetJoin), TeamAccounts.InviteCopy.join(en))
        val expired = ApiError.parse(410, """{"code":"TEAM_INVITE_EXPIRED","message":"x"}""".encodeToByteArray())
        assertEquals(en.t(Settings.teamJoinRefuseExpiredTitle), TeamAccounts.InviteCopy.refusal(expired, en)?.first)
        assertNotEquals(zh.t(Settings.teamInviteSheetTitle), en.t(Settings.teamInviteSheetTitle))
        assertFalse(zh.t(Settings.teamJoinRefuseOtherText).isEmpty())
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