package io.orbitd.android.navigation

import androidx.compose.animation.AnimatedVisibilityScope
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.encodeToString

internal const val PAGE_PUSH_DURATION_MS = 300
internal const val PAGE_POP_DURATION_MS = 280
internal const val PAGE_CROSSFADE_DURATION_MS = 200
internal const val PAGE_SCRIM_MAX_ALPHA = 0.10f

/** Material 3 emphasized decelerate: immediate lift off the tap and a smooth rest. */
internal val PageTransitionEasing = CubicBezierEasing(0.2f, 0f, 0f, 1f)

internal enum class RouteTransitionKind {
    PUSH,
    POP,
    CROSSFADE,
}

/** Snapshot of the currently displayed navigation frame for [androidx.compose.animation.AnimatedContent].
 *  Keeping [canGoBack] and [fromSessionId] on the entry lets an exiting page keep its own chrome while animating away,
 *  and lets in-place stack updates under the same top route (such as `underFolder`) update chrome without re-animating. */
@Immutable
internal data class PageTransitionEntry(
    val route: OrbitRoute,
    val key: String,
    val section: String,
    val depth: Int,
    val canGoBack: Boolean,
    val fromSessionId: String?,
    val kind: RouteTransitionKind,
    val zIndex: Float,
)

internal fun PageTransitionEntry?.advanceTo(navigation: OrbitNavigation): PageTransitionEntry {
    val route = navigation.current
    val key = Wire.json.encodeToString(route)
    val depth = navigation.frames.size
    val canGoBack = navigation.canGoBack
    val fromSessionId = navigation.frames.getOrNull(navigation.frames.lastIndex - 1)
        ?.takeIf { it.destination == Destination.SESSION }?.id

    if (this == null) {
        return PageTransitionEntry(
            route = route,
            key = key,
            section = navigation.section,
            depth = depth,
            canGoBack = canGoBack,
            fromSessionId = fromSessionId,
            kind = RouteTransitionKind.CROSSFADE,
            zIndex = 0f,
        )
    }

    // Same top route (e.g. underFolder inserted a folder behind an open session, or no-op navigation):
    // keep contentKey, kind, and zIndex unchanged so AnimatedContent does not trigger a transition.
    if (this.key == key) {
        return copy(
            route = route,
            section = navigation.section,
            depth = depth,
            canGoBack = canGoBack,
            fromSessionId = fromSessionId,
        )
    }

    val kind = when {
        this.section != navigation.section -> RouteTransitionKind.CROSSFADE
        depth > this.depth -> RouteTransitionKind.PUSH
        depth < this.depth -> RouteTransitionKind.POP
        else -> RouteTransitionKind.CROSSFADE
    }
    val nextZ = when (kind) {
        RouteTransitionKind.PUSH -> this.zIndex + 1f
        RouteTransitionKind.POP -> this.zIndex - 1f
        RouteTransitionKind.CROSSFADE -> this.zIndex + 1f
    }
    return PageTransitionEntry(
        route = route,
        key = key,
        section = navigation.section,
        depth = depth,
        canGoBack = canGoBack,
        fromSessionId = fromSessionId,
        kind = kind,
        zIndex = nextZ,
    )
}

@Composable
internal fun rememberPageTransitionEntry(navigation: OrbitNavigation): PageTransitionEntry {
    val previous = remember { PageTransitionRef() }
    val current = remember(navigation) { previous.value.advanceTo(navigation) }
    SideEffect { previous.value = current }
    return current
}

private class PageTransitionRef {
    var value: PageTransitionEntry? = null
}

internal fun pageTransitionSpec(
    target: PageTransitionEntry,
    layoutDirection: LayoutDirection,
): ContentTransform {
    val dir = if (layoutDirection == LayoutDirection.Rtl) -1 else 1
    return when (target.kind) {
        RouteTransitionKind.PUSH -> (
            slideInHorizontally(tween(PAGE_PUSH_DURATION_MS, easing = PageTransitionEasing)) { dir * it }
                togetherWith slideOutHorizontally(tween(PAGE_PUSH_DURATION_MS, easing = PageTransitionEasing)) { -dir * (it / 4) }
            ).apply { targetContentZIndex = target.zIndex }

        RouteTransitionKind.POP -> (
            slideInHorizontally(tween(PAGE_POP_DURATION_MS, easing = PageTransitionEasing)) { -dir * (it / 4) }
                togetherWith slideOutHorizontally(tween(PAGE_POP_DURATION_MS, easing = PageTransitionEasing)) { dir * it }
            ).apply { targetContentZIndex = target.zIndex }

        RouteTransitionKind.CROSSFADE -> (
            fadeIn(tween(PAGE_CROSSFADE_DURATION_MS, easing = FastOutSlowInEasing))
                togetherWith fadeOut(tween(PAGE_CROSSFADE_DURATION_MS, easing = FastOutSlowInEasing))
            ).apply { targetContentZIndex = target.zIndex }
    }
}

/** Simple forward/back horizontal slide with parallax for two-state pages (e.g. signed-out Build information). */
internal fun slidePageTransition(push: Boolean, layoutDirection: LayoutDirection): ContentTransform {
    val dir = if (layoutDirection == LayoutDirection.Rtl) -1 else 1
    return if (push) {
        (slideInHorizontally(tween(PAGE_PUSH_DURATION_MS, easing = PageTransitionEasing)) { dir * it }
            togetherWith slideOutHorizontally(tween(PAGE_PUSH_DURATION_MS, easing = PageTransitionEasing)) { -dir * (it / 4) })
            .apply { targetContentZIndex = 1f }
    } else {
        (slideInHorizontally(tween(PAGE_POP_DURATION_MS, easing = PageTransitionEasing)) { -dir * (it / 4) }
            togetherWith slideOutHorizontally(tween(PAGE_POP_DURATION_MS, easing = PageTransitionEasing)) { dir * it })
            .apply { targetContentZIndex = 0f }
    }
}

/** Wraps one page slot inside [androidx.compose.animation.AnimatedContent]:
 *  - paints an opaque surface and a subtle leading-edge shadow on the sliding top page during push/pop,
 *  - dims the lower parallax page softly during push/pop (zero draw overhead at rest),
 *  - blocks pointer input and clears semantics on exiting slots so mid-transition taps and queries target only the active page. */
@Composable
internal fun AnimatedVisibilityScope.PageTransitionSlot(
    entry: PageTransitionEntry,
    activeKind: () -> RouteTransitionKind,
    backgroundColor: Color,
    content: @Composable (isExiting: Boolean) -> Unit,
) {
    // Reading `transition.targetState` guarantees the exiting slot reacts immediately even when
    // AnimatedContent reuses its cached lambda for the leaving content.
    val isExiting = transition.targetState == EnterExitState.PostExit
    val currentKind = activeKind()
    val isTopSliding = (!isExiting && entry.kind == RouteTransitionKind.PUSH) ||
        (isExiting && currentKind == RouteTransitionKind.POP)
    val isBottomParallax = (isExiting && currentKind == RouteTransitionKind.PUSH) ||
        (!isExiting && entry.kind == RouteTransitionKind.POP)
    val duration = if (currentKind == RouteTransitionKind.POP) PAGE_POP_DURATION_MS else PAGE_PUSH_DURATION_MS
    val scrimAlpha by transition.animateFloat(
        transitionSpec = { tween(duration, easing = PageTransitionEasing) },
        label = "page-scrim",
    ) { state ->
        if (isBottomParallax && state != EnterExitState.Visible) PAGE_SCRIM_MAX_ALPHA else 0f
    }
    val exitingModifier = if (isExiting) {
        Modifier
            .clearAndSetSemantics {}
            .pointerInput(Unit) {
                awaitPointerEventScope {
                    while (true) {
                        awaitPointerEvent(PointerEventPass.Initial).changes.forEach { it.consume() }
                    }
                }
            }
    } else {
        Modifier
    }
    Box(
        Modifier
            .fillMaxSize()
            .graphicsLayer {
                if (isTopSliding && transition.isRunning) {
                    shadowElevation = 12.dp.toPx()
                    ambientShadowColor = Color.Black
                    spotShadowColor = Color.Black
                }
            }
            .background(backgroundColor)
            .then(exitingModifier),
    ) {
        content(isExiting)
        if (scrimAlpha > 0f) {
            Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = scrimAlpha)))
        }
    }
}
