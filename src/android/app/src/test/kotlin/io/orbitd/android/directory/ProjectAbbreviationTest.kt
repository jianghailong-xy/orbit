package io.orbitd.android.directory

import org.junit.Assert.assertEquals
import org.junit.Test

/** The member mark's abbreviation (owner 2026-11-29, docs/mocks/session-row-project-abbr): the same cases as the web's
 * `projectAbbreviation` tests and OrbitKit's `testTheMarksAbbreviationIsTheWebsRule`. */
class ProjectAbbreviationTest {
    @Test fun theRuleIsTheWebsAndTheSwifts() {
        listOf(
            "Whiteboard fleet gate" to "WFG",
            "Runner link v1" to "RLV",
            "The list freshness project" to "LFP",
            "Orbit files: drive, sync and share for the web" to "OFDS",
            "launch" to "L",
            "The" to "T",
            "機隊作業目錄" to "機隊",
            "白板選門：純測試腳本" to "白板",
            "「白板」機組" to "白板",
            "機" to "機",
            "CDD14 NRSA 起步" to "CN起",
            "  --- " to "",
            "" to "",
        ).forEach { (title, abbreviation) -> assertEquals(title, abbreviation, projectAbbreviation(title)) }
    }

    @Test fun theMarksHintCarriesTheProgressWhereItIsKnown() {
        val listed = SessionProjectMark("p", "Whiteboard fleet gate", "OPEN", ProjectTaskCounts(57, 0, 85), 3)
        assertEquals("WFG", listed.abbreviation)
        assertEquals("Whiteboard fleet gate · 57/85 done · open its sessions", listed.hint)
        assertEquals("Whiteboard fleet gate · open its sessions", listed.copy(taskCounts = null).hint)
    }
}
