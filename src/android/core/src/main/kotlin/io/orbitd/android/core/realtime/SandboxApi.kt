package io.orbitd.android.core.realtime

import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.protocol.ProtocolException
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * The door the session panel's Sandboxes row reads and acts through (web `listSandboxes` / `stopSandbox` /
 * `deleteSandbox`, docs/sandbox-design.md §9). [SandboxApi] talks to the apiserver; the reader's tests fake it.
 */
interface SandboxDoor {
    /** The account's sandboxes (GET /sandboxes?runsForSessionId=<session>). An apiserver from before the parameter
     * answers the whole account's list, so the caller still filters on runsForSessionId. A 404 says the server has
     * sandboxes switched off: null, and the row draws nothing and does not retry. */
    suspend fun list(): List<JsonObject>?
    /** Stop a running sandbox (POST /sandboxes/:id/stop): its processes end, its disk is kept for 30 days. */
    suspend fun stop(id: String)
    /** Delete a kept sandbox (DELETE /sandboxes/:id): its disk goes now, not after 30 days. */
    suspend fun delete(id: String)
}

class SandboxApi(private val api: OrbitApi, private val handle: SessionHandle, private val sessionId: String) : SandboxDoor {
    override suspend fun list(): List<JsonObject>? = try {
        (Wire.decode(
            api.request(handle, ApiRequest(listOf("sandboxes"), query = listOf("runsForSessionId" to sessionId))).body,
            JsonElement.serializer(),
        ) as? JsonArray)?.filterIsInstance<JsonObject>() ?: throw ProtocolException()
    } catch (error: ApiError) {
        if (error.status == 404) null else throw error
    }

    override suspend fun stop(id: String) {
        api.request(handle, ApiRequest(listOf("sandboxes", id, "stop"), HttpMethod.POST))
    }

    override suspend fun delete(id: String) {
        api.request(handle, ApiRequest(listOf("sandboxes", id), HttpMethod.DELETE))
    }
}
