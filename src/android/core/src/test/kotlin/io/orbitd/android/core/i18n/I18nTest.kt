package io.orbitd.android.core.i18n

import io.orbitd.android.core.i18n.generated.Auth
import io.orbitd.android.core.i18n.generated.Common
import java.io.File
import java.util.Date
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Test

class I18nTest {
    @Test fun localeFixture() {
        val file = generateSequence(File(".").absoluteFile) { it.parentFile }
            .map { File(it, "src/shared/src/i18n-match.fixture.json") }.first { it.isFile }
        for (row in Json.parseToJsonElement(file.readText()).jsonArray) {
            val item = row.jsonObject
            val candidates = item.getValue("candidates").jsonArray.map { it.jsonPrimitive.content }
            assertEquals(candidates.toString(), item.getValue("expected").jsonPrimitive.content, matchUiLanguage(candidates).tag)
        }
    }

    @Test fun catalogRendering() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        assertEquals("Welcome, <b>Orbit</b>", en.t(Auth.welcome, mapOf("name" to "<b>Orbit</b>")))
        assertEquals("欢迎，Orbit", zh.t(Auth.welcome, mapOf("name" to "Orbit")))
        assertEquals(listOf("None selected", "1 selected", "2 selected"), (0..2).map { en.t(Common.selectedCount, mapOf("count" to it)) })
        assertEquals(listOf("未选择", "已选择 1 项", "已选择 2 项"), (0..2).map { zh.t(Common.selectedCount, mapOf("count" to it)) })
        // selectedCount uses ICU #; dayAgo retains the explicit {count} form.
        assertEquals("42 selected", en.t(Common.selectedCount, mapOf("count" to 42)))
        assertEquals("已选择 42 项", zh.t(Common.selectedCount, mapOf("count" to 42)))
        assertEquals("1 day ago", en.t(Common.dayAgo, mapOf("count" to 1)))
        assertEquals("2 days ago", en.t(Common.dayAgo, mapOf("count" to 2)))
        assertTrue(en.segments(Auth.terms).contains(Segment.Tag(0, listOf(Segment.Text("Terms of Service")))))
        assertTrue(zh.segments(Auth.terms).contains(Segment.Tag(1, listOf(Segment.Text("隐私政策")))))
        assertEquals("2 天前", zh.formatRelativeTime(-2, UiRelativeUnit.DAY))
        assertEquals("1,234.5", en.formatNumber(1234.5))
        assertNotEquals(en.formatDate(Date(0)), zh.formatDate(Date(0)))
    }
}
