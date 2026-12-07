package io.orbitd.android.management

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.*
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.core.auth.AuthState
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Instant

/**
 * Add Runner's machine with no browser (iOS AddRunnerSheet), against the fixture's runners/device routes: a request still PENDING offers
 * Deny beside Approve, both wait while either press is in flight, and Deny posts runners/device/:code/deny and then says nothing was
 * added, in the web /enroll page's words; one already DENIED opens as denied, with no Approve; a decision the server refuses says the
 * server's sentence where failures show and leaves the request to decide; approving and a runner already of the name say the page's words.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ManagementShellApplication::class)
class AddRunnerDialogTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()
    private val fixture = ManagementFixture

    @Before fun start() { fixture.reset() }

    /** The dialog, with the code `orbit register` printed typed in, once the machine it names shows. */
    private fun lookUp() {
        val session = fixture.session()
        runBlocking { fixture.signIn(session) }
        val api = ManagementApi(session, (session.state.value as AuthState.SignedIn).handle)
        compose.setContent { AddRunnerDialog(api, {}) {} }
        compose.onNode(hasSetTextAction()).performTextInput(fixture.DEVICE_CODE)
        await("vmi3337007")
    }
    private fun await(text: String) = compose.waitUntil(60_000) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }
    private fun press(label: String) = hasText(label) and hasClickAction()
    private fun presses(label: String) = compose.onAllNodes(press(label)).fetchSemanticsNodes().size
    /** Pressed through its semantics once it can be: a dialog's buttons take no injected touch while it settles. */
    private fun tap(label: String) {
        compose.waitUntil(60_000) { compose.onAllNodes(press(label) and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(press(label)).performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
    }
    private fun decisions() = fixture.calls.filter { it.startsWith("POST runners/device/") }

    /** The agent already on that machine first (docs/mocks/add-runner-with-agent): its prompt with Copy prompt, then the command. */
    @Test fun theAgentsPromptComesBeforeTheCommand() {
        val session = fixture.session()
        runBlocking { fixture.signIn(session) }
        val api = ManagementApi(session, (session.state.value as AuthState.SignedIn).handle)
        compose.setContent { AddRunnerDialog(api, {}) {} }
        val prompt = io.orbitd.android.composer.WelcomeCopy.welcomeAgentPrompt(RunnerPage.origin(api.handle.account.server))
        await(prompt)
        fun top(text: String) = compose.onAllNodesWithText(text).fetchSemanticsNodes().single().boundsInRoot.top
        assertTrue(top(RunnerCopy.ASK_AGENT) < top(prompt))
        assertTrue(top(prompt) < top(RunnerCopy.RUN_YOURSELF))
        assertTrue(top(RunnerCopy.RUN_YOURSELF) < top(RunnerCopy.ADD_LEAD))
        assertEquals(1, presses(io.orbitd.android.composer.WelcomeCopy.WELCOME_COPY_PROMPT))
    }

    /** Opened by an `/enroll?code=…` link: that machine's approval alone, its code already looked up — none of the setup. */
    @Test fun anEnrollLinkOpensOnlyThatMachinesApproval() {
        val session = fixture.session()
        runBlocking { fixture.signIn(session) }
        val api = ManagementApi(session, (session.state.value as AuthState.SignedIn).handle)
        compose.setContent { AddRunnerDialog(api, {}, enrollCode = fixture.DEVICE_CODE) {} }
        await("vmi3337007")
        assertEquals(1, compose.onAllNodesWithText(RunnerCopy.ENROLL_TITLE).fetchSemanticsNodes().size)
        await(RunnerCopy.ENROLL_CODE_HINT)
        await(RunnerCopy.ENROLL_NOTE)
        assertEquals(1, compose.onAllNodesWithText(fixture.DEVICE_CODE).fetchSemanticsNodes().size)
        assertEquals(1, presses(RunnerCopy.APPROVE))
        for (setup in listOf(RunnerCopy.ASK_AGENT, RunnerCopy.RUN_YOURSELF, RunnerCopy.WAITING_FOR_NEW, RunnerCopy.NO_BROWSER,
            RunnerCopy.DEVICE_CODE_FOOTER)) {
            assertEquals(setup, 0, compose.onAllNodesWithText(setup).fetchSemanticsNodes().size)
        }
    }

    private fun openLink() {
        val session = fixture.session()
        runBlocking { fixture.signIn(session) }
        val api = ManagementApi(session, (session.state.value as AuthState.SignedIn).handle)
        compose.setContent { AddRunnerDialog(api, {}, enrollCode = fixture.DEVICE_CODE) {} }
    }

    /** A link whose request is gone opens the web page's expired state — title, how to get a new one, `orbit register` to copy — and
     * never the server's "not found or expired". */
    @Test fun aGoneLinkSaysItExpiredAndOffersOrbitRegister() {
        fixture.deviceGone = true
        openLink()
        await(RunnerCopy.ENROLL_EXPIRED)
        await(RunnerCopy.ENROLL_EXPIRED_DETAIL)
        assertEquals(1, compose.onAllNodes(hasTestTag("enroll-register-command") and hasClickAction()).fetchSemanticsNodes().size)
        assertEquals(0, compose.onAllNodesWithText("not found or expired", substring = true).fetchSemanticsNodes().size)
        assertEquals(0, presses(RunnerCopy.APPROVE))
    }

    /** Gone while the dialog sat open: the press turns the page into the expired one, in place of the request. */
    @Test fun aLinkGoneBeforeThePressTurnsIntoTheExpiredPage() {
        openLink()
        await("vmi3337007")
        fixture.deviceGone = true
        tap(RunnerCopy.APPROVE)
        await(RunnerCopy.ENROLL_EXPIRED)
        assertEquals(0, compose.onAllNodesWithText("not found or expired", substring = true).fetchSemanticsNodes().size)
    }

    /** A link's name-taken request is titled Re-register, and once approved offers the minted runner's first session. */
    @Test fun aLinksRequestReregistersAndThenOffersASession() {
        fixture.deviceConflict = true
        openLink()
        await(RunnerCopy.ENROLL_REREGISTER_TITLE)
        tap(RunnerCopy.REREGISTER)
        await(RunnerCopy.DEVICE_APPROVED)
        await(io.orbitd.android.composer.MachineSetupCopy.START_A_SESSION)
    }

    @Test fun aPendingRequestOffersDenyBesideApproveAndDenyingSaysNothingWasAdded() {
        lookUp()
        compose.onNode(press(RunnerCopy.APPROVE)).assertIsEnabled()
        compose.onNode(press(RunnerCopy.DENY)).assertIsEnabled()
        val gate = CompletableDeferred<Unit>().also { fixture.deviceGate = it }
        tap(RunnerCopy.DENY)
        // Both wait while the press is in flight.
        compose.waitUntil(10_000) { compose.onAllNodes(press(RunnerCopy.DENY) and isNotEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(press(RunnerCopy.APPROVE)).assertIsNotEnabled()
        gate.complete(Unit)
        await(RunnerCopy.DEVICE_DENIED)
        await(RunnerCopy.DEVICE_DENIED_DETAIL)
        assertEquals(listOf("POST runners/device/${fixture.DEVICE_CODE}/deny"), decisions())
        assertEquals("no Approve once it is denied", 0, presses(RunnerCopy.APPROVE))
        assertEquals(0, presses(RunnerCopy.DENY))
    }

    @Test fun aRequestAlreadyDecidedOpensOnItsDecisionWithNoApprove() {
        fixture.deviceStatus = "DENIED"
        lookUp()
        await(RunnerCopy.DEVICE_DENIED)
        await(RunnerCopy.DEVICE_DENIED_DETAIL)
        assertEquals("a denied request offers no Approve", 0, presses(RunnerCopy.APPROVE))
        assertEquals(0, presses(RunnerCopy.DENY))
        assertEquals(0, presses(RunnerCopy.REREGISTER))
        assertTrue("opening it decides nothing", decisions().isEmpty())
    }

    @Test fun anApprovedRequestOpensRegistered() {
        fixture.deviceStatus = "APPROVED"
        lookUp()
        await(RunnerCopy.DEVICE_APPROVED)
        await(RunnerCopy.deviceApprovedDetail("devbox"))
        assertEquals(0, presses(RunnerCopy.APPROVE))
        assertEquals(0, presses(RunnerCopy.DENY))
        assertTrue(decisions().isEmpty())
    }

    @Test fun aDecisionTheServerRefusesSaysItsSentenceAndTheRequestStaysToDecide() {
        lookUp()
        // Denied from a browser after this lookup read it PENDING.
        fixture.deviceStatus = "DENIED"
        tap(RunnerCopy.APPROVE)
        await("This registration request was denied — run `orbit register` again")
        compose.onNode(press(RunnerCopy.APPROVE)).assertIsEnabled()
        compose.onNode(press(RunnerCopy.DENY)).assertIsEnabled()
        // And the other way round: approved meanwhile, then denied here.
        fixture.deviceStatus = "APPROVED"
        tap(RunnerCopy.DENY)
        await("This registration request was already approved")
        assertEquals(0, compose.onAllNodesWithText("This registration request was denied", substring = true).fetchSemanticsNodes().size)
        assertEquals(listOf("POST runners/device/${fixture.DEVICE_CODE}/approve", "POST runners/device/${fixture.DEVICE_CODE}/deny"), decisions())
        assertEquals(0, compose.onAllNodesWithText(RunnerCopy.DEVICE_DENIED, substring = true).fetchSemanticsNodes().size)
    }

    @Test fun aRunnerOfTheSameNameAndApprovingSayThePagesWords() {
        fixture.deviceConflict = true
        fixture.deviceLastSeen = Instant.now().minusSeconds(3 * 86_400 + 600).toString()
        lookUp()
        await(RunnerCopy.deviceNameTaken("devbox"))
        await("Last online 3d ago. ${RunnerCopy.DEVICE_NAME_TAKEN_DETAIL}")
        assertEquals("the old button's words are gone", 0, presses("Re-register machine"))
        compose.onNode(press(RunnerCopy.DENY)).assertIsEnabled()
        tap(RunnerCopy.REREGISTER)
        await(RunnerCopy.DEVICE_APPROVED)
        await(RunnerCopy.deviceApprovedDetail("devbox"))
        assertEquals(listOf("POST runners/device/${fixture.DEVICE_CODE}/approve"), decisions())
        assertEquals(0, presses(RunnerCopy.REREGISTER))
        assertEquals(0, presses(RunnerCopy.DENY))
    }
}
