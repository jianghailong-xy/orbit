package io.orbitd.android.navigation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Which orbitd.io pages a tapped link opens in the app, and which still leave: OrbitKit's `OrbitPageLinkTests`
 *  (88b49d839f), case for case, each page as the route of the Android screen for it. */
class OrbitPageLinkTest {
    private val host = "https://orbitd.io"
    private val taskId = "34TcwNgAIo6tGUiIKjqnQ"
    private val projectId = "34Tcl0kralZrY8opuLJU4"

    private fun page(path: String, host: String = this.host) = OrbitLinks.page("https://orbitd.io$path", host)
    private fun route(destination: Destination, id: String? = null) =
        OrbitRoute(destination, id?.let { ObjectId.canonical(it)!! }, origin = Origin.LINK)
    private fun settings(page: String? = null) = OrbitRoute(Destination.SETTINGS, page, origin = Origin.LINK)

    @Test fun sectionsOpenHere() {
        assertEquals(route(Destination.WORKSPACES), page(""))
        assertEquals(route(Destination.WORKSPACES), page("/"))
        assertEquals(route(Destination.RUNNER), page("/runners"))
        assertEquals(route(Destination.RUNNER), page("/infrastructure"))
        assertEquals(route(Destination.RUNNER), page("/runners/register"))
        assertEquals(route(Destination.RUNNER), page("/settings/terminals"))
        assertEquals(route(Destination.PROJECTS), page("/projects"))
        assertEquals(route(Destination.TASKS), page("/tasks"))
        assertEquals(route(Destination.WIKI), page("/wiki"))
        assertEquals(route(Destination.SCHEDULED), page("/scheduled"))
        assertEquals(route(Destination.WATCH), page("/following"))
        assertEquals(route(Destination.DRIVE), page("/drive"))
    }

    @Test fun onePageOfASection() {
        assertEquals(route(Destination.RUNNER, "HPC1"), page("/runners/HPC1"))
        assertEquals(route(Destination.RUNNER, "HPC1"), page("/settings/machines/HPC1"))
        assertEquals(route(Destination.DRAFT, "HPC1"), page("/runners/HPC1/new"))
        assertEquals(route(Destination.TASK, taskId), page("/projects/$projectId/tasks/$taskId"))
        assertEquals(route(Destination.PROJECT, projectId), page("/projects/$projectId/landings"))
        assertEquals(route(Destination.WIKI_ENTRY, "34UDFnrgM4q5oGQloG3uq"), page("/wiki/orbit/e/34UDFnrgM4q5oGQloG3uq"))
        assertEquals(route(Destination.WATCH, "w1"), page("/following?watch=w1"))
        assertEquals(route(Destination.SCHEDULED, "s1"), page("/scheduled?id=s1"))
    }

    @Test fun settingsPages() {
        assertEquals(settings(), page("/settings"))
        assertEquals(settings(), page("/settings/appearance"))
        assertEquals(settings("sessions"), page("/settings/general"))
        assertEquals(settings("notifications"), page("/settings/notifications"))
        assertEquals(route(Destination.DRIVE_STORAGE), page("/settings/storage"))
        assertEquals(settings("sandboxes"), page("/settings/sandboxes"))
        assertEquals(settings("account"), page("/settings/profile"))
        assertEquals(settings("account"), page("/settings/account"))
        assertEquals(settings("sharing"), page("/settings/shared-links"))
        assertEquals(settings("access-tokens"), page("/settings/access-tokens"))
        assertEquals(settings("github"), page("/settings/integrations/github"))
        assertEquals(settings("providers"), page("/settings/providers"))
        assertEquals(settings("model-routing"), page("/settings/providers/routing"))
        assertEquals(settings("model-routing"), page("/settings/providers/tiers"))
        assertEquals(settings("model-routing"), page("/settings/routing-report"))
    }

    /** Pages with no screen here, and other servers, still leave for the browser. */
    @Test fun everythingElseLeaves() {
        listOf("/help", "/help/runners/install", "/privacy", "/admin", "/s/tok", "/dl/x", "/install",
            "/api/runner/tasks/$taskId", "/runners/HPC1/browser", "/settings/secrets",
            "/settings/machines/new", "/settings/machines/managed", "/settings/integrations/feishu",
            "/cli-login", "/login", "/wiki/orbit", "/projects/not-an-id/tasks/$taskId").forEach {
            assertNull(it, page(it))
            assertNull(it, OrbitLinks.parse("$host$it", host))
        }
        assertNull(page("/runners", host = "https://other.example.com"))
        assertNull(OrbitLinks.page("https://orbitd.io:8443/runners", host))
        // OrbitKit's last case, a host kept without its scheme, has no Android form: the signed-in server is a whole URL.
        assertEquals(route(Destination.RUNNER), OrbitLinks.page("https://orbitd.io:443/runners", host))
    }

    /** A server under a path of its host has its pages under that path, as [OrbitLinks.parse] reads its objects. */
    @Test fun pagesOfAServerUnderAPath() {
        val server = "https://orbitd.io/install1"
        assertEquals(route(Destination.WORKSPACES), OrbitLinks.page(server, server))
        assertEquals(route(Destination.RUNNER), OrbitLinks.page("$server/runners/", server))
        assertNull(OrbitLinks.page("https://orbitd.io/runners", server))
    }
}
