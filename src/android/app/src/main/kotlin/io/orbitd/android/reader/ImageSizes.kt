package io.orbitd.android.reader

import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.navigation.ObjectId
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull

/**
 * The pixel sizes the server states for the session's pictures, so a transcript image holds its final box while its bytes
 * load (web `eventImageSizes`, shared `imageSizes.ts`). A `user` event's `attachments[]` carry `width`/`height`; any event
 * whose text links `orbit-attachment:<id>` may carry `imageSizes`, keyed by the id as the text writes it. Sizes are upright.
 */
internal object ImageSizes {
    /** Every size the loaded [events] state, by canonical attachment id: an id is the same picture wherever it is drawn. */
    fun of(events: List<RunEvent>): Map<String, IntSize> {
        val sizes = HashMap<String, IntSize>()
        events.forEach { event ->
            (event.fields["attachments"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>().forEach { ref ->
                val id = ref.string("id") ?: return@forEach
                sizeOf(ref)?.let { sizes[ObjectId.canonical(id) ?: id] = it }
            }
            (event.fields["imageSizes"] as? JsonObject)?.forEach { (id, value) ->
                (value as? JsonObject)?.let(::sizeOf)?.let { sizes[ObjectId.canonical(id) ?: id] = it }
            }
        }
        return sizes
    }

    /** The size [sizes] know for [source], an `orbit-attachment:` link; null for any other picture. */
    fun lookup(sizes: Map<String, IntSize>, source: String): IntSize? {
        if (!source.startsWith("orbit-attachment:")) return null
        val id = source.removePrefix("orbit-attachment:")
        return sizes[ObjectId.canonical(id) ?: id]
    }

    /** Two positive whole numbers, or nothing. */
    private fun sizeOf(value: JsonObject): IntSize? {
        fun dimension(key: String) = (value[key] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull?.takeIf { it > 0 }
        return IntSize(dimension("width") ?: return null, dimension("height") ?: return null)
    }

    /** The box a transcript image of [width] × [height] px is drawn in, a pixel to a dp as on iOS: in prose fitted to
     * 300 × 460 dp and never upscaled (iOS `MarkdownImageView`); a sent image ([inBubble]) fitted to 300 × 360 dp, small
     * ones grown to it (iOS `ChatAttachmentImage`). The placeholder and the loaded picture both take it. */
    fun fit(width: Int, height: Int, inBubble: Boolean): DpSize {
        val k = if (inBubble) minOf(300f / width, 360f / height) else minOf(300f / width, 460f / height, 1f)
        return DpSize((width * k).dp, (height * k).dp)
    }
}
