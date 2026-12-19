package io.orbitd.android.directory

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable

/** One project's answer in `GET /sessions/project-placement`, as far as the Open list reads it: its coordinator, Open or Completed,
 *  wherever it runs; null for a project with none (or one in Trash). */
@Serializable
internal data class ProjectPlacement(val projectId: String, val coordinator: DirectorySession? = null)

@Serializable
internal data class ProjectPlacementAnswer(val projects: List<ProjectPlacement> = emptyList())

/**
 * Open's coordinators that the account's Open list does not hold, because they are Completed. Where one runs still decides whether
 * its project is a row in this workspace or its Open members are rows of their own, as the web's Open list reads it
 * (`useSessionProjectData`) and iOS's (`AgentsModel.placeOpenCoordinators`). Without it a member of a project whose coordinator was
 * completed in another workspace became a project row saying "No coordinator".
 */
internal object OpenProjectPlacement {
    /** The projects this workspace's Open rows ([local]) are members of whose coordinator the account's Open list ([open]) does not
     *  hold, sorted, so an unchanged list asks again for nothing. */
    fun missing(local: List<DirectorySession>, open: List<DirectorySession>): List<String> {
        val held = open.mapNotNullTo(HashSet()) { session ->
            session.projectMembership?.takeIf { it.isCoordinator }?.let { SessionProjectGrouping.key(it.projectId) }
        }
        return local.mapNotNull { it.projectMembership?.projectId }
            .distinctBy(SessionProjectGrouping::key)
            .filter { SessionProjectGrouping.key(it) !in held }
            .sorted()
    }
}

/** The coordinators [projectIds]'s placement names, read once each time the set changes; the last answer while a read fails. */
@Composable
internal fun rememberOpenPlacedCoordinators(api: DirectoryApi, projectIds: List<String>): State<List<DirectorySession>> {
    val placed = remember(api) { mutableStateOf<List<DirectorySession>>(emptyList()) }
    LaunchedEffect(api, projectIds) {
        if (projectIds.isEmpty()) { placed.value = emptyList(); return@LaunchedEffect }
        try {
            placed.value = api.read(listOf("sessions", "project-placement"), ProjectPlacementAnswer.serializer(),
                listOf("view" to SessionView.OPEN.query, "projectIds" to projectIds.joinToString(","))).projects.mapNotNull { it.coordinator }
        } catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { }
    }
    return placed
}
