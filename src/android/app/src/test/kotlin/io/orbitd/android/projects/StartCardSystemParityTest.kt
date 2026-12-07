package io.orbitd.android.projects

import org.junit.Assert.assertEquals
import org.junit.Test

/** The cross-client pins of the start card's shared numbers: the table in docs/design/start-card-system.md, section 7. The
 * browser's `startCardSystem.parity.test.ts` and OrbitKit's `StartCardSystemParityTests` assert the same values; change all
 * three with the table. */
class StartCardSystemParityTest {
    @Test fun sharedNumbersAreTheSpecTable() {
        assertEquals(720.0, StartProjectCopy.reviewCompactBelow, 0.0)
        assertEquals(1100.0, StartProjectCopy.reviewWideFrom, 0.0)
        assertEquals(680.0, StartProjectCopy.reviewPlanColumn, 0.0)
        assertEquals(0.7, StartProjectCopy.planGraphMinFit, 0.0)
        assertEquals(0.75, StartProjectCopy.planGraphReadableScale, 0.0)
        assertEquals(260.0, StartProjectCopy.planPreviewHeight, 0.0)
    }
}
