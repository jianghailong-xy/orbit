package io.orbitd.android.navigation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** What the composer's `@` sends besides a session (docs/mocks/at-workspace-machine): tapping one in a bubble opens its page. */
class AtReferenceLinksTest {
    private val id = "0198b0a1-7c3e-7d2a-9b11-5f2e8c4d6a06"

    @Test fun aMachineLinkOpensTheMachinesPage() {
        assertEquals(OrbitRoute(Destination.RUNNER, id, origin = Origin.LINK), OrbitLinks.parse("orbit-machine:$id"))
    }

    @Test fun aWorkspaceLinkOpensTheWorkspaceAsTheDrawerDoes() {
        assertEquals(OrbitRoute(Destination.WORKSPACE, id, id, origin = Origin.LINK), OrbitLinks.parse("orbit-workspace:$id"))
    }

    @Test fun neitherIsAnOrbitDeepLinkHost() {
        assertNull(OrbitLinks.parse("orbit://workspace/$id"))
        assertNull(OrbitLinks.parse("orbit://machine/$id"))
    }
}
