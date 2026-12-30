package io.orbitd.android.teams

import io.orbitd.android.core.auth.AccountKey
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.teams.AccountKind
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.core.teams.AccountSummary
import org.junit.Assert.assertEquals

/** The accounts as somebody with [role] in a team reads them while in it, or in their own account for null. */
internal fun accountsAs(role: AccountRole?): AccountsState {
    val key = AccountKey("https://fixture.test", "u1", if (role == null) null else "t1")
    // The core's own to make: a page under test here has no session to take one from.
    val handle = SessionHandle::class.java.getDeclaredConstructor(AccountKey::class.java).newInstance(key)
    return AccountsState(listOf(AccountSummary("u1", AccountKind.PERSONAL, "Fixture"), AccountSummary("t1", AccountKind.TEAM, "Acme", role = role ?: AccountRole.MEMBER)), handle)
        .also { assertEquals("the team this test means to be in", role != null, it.team != null) }
}
