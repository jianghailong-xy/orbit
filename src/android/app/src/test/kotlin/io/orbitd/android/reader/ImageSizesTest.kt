package io.orbitd.android.reader

import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.IntSize
import io.orbitd.android.core.realtime.RunEvent
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The sizes the server writes into transcript events (shared `imageSizes.ts`), read into the session's one map. */
class ImageSizesTest {
    private val sent = "01a0cca7-8609-70ed-a0e2-d4b55b800001"
    private val linked = "01a0cca7-8609-70ed-a0e2-d4b55b800002"
    private val other = "01a0cca7-8609-70ed-a0e2-d4b55b800003"

    private fun event(type: String, payload: String) = RunEvent(type, seq = 1, payload = Json.parseToJsonElement(payload))

    @Test fun aUserEventsAttachmentsAndAReplysImageSizesFillOneMap() {
        val sizes = ImageSizes.of(listOf(
            event("user", """{"text":"look","attachments":[{"id":"$sent","mime":"image/png","name":"a.png","width":1200,"height":800}]}"""),
            // Keyed as the text writes the id: upper case is the same picture.
            event("assistant", """{"text":"![shot](orbit-attachment:${linked.uppercase()})","imageSizes":{"${linked.uppercase()}":{"width":640,"height":1136}}}"""),
        ))
        assertEquals(mapOf(sent to IntSize(1200, 800), linked to IntSize(640, 1136)), sizes)
        assertEquals(IntSize(640, 1136), ImageSizes.lookup(sizes, "orbit-attachment:$linked"))
        assertEquals(IntSize(1200, 800), ImageSizes.lookup(sizes, "orbit-attachment:${sent.uppercase()}"))
        // A size stated anywhere applies wherever the id is drawn; any other picture has none.
        assertNull(ImageSizes.lookup(sizes, "orbit-attachment:$other"))
        assertNull(ImageSizes.lookup(sizes, "https://example.test/$sent.png"))
    }

    @Test fun anythingButTwoPositiveWholeNumbersIsIgnored() {
        val sizes = ImageSizes.of(listOf(
            event("user", """{"attachments":[
                {"id":"$sent","mime":"image/png","width":0,"height":800},
                {"id":"$linked","mime":"image/png","width":"1200","height":800},
                {"id":"$other","mime":"image/png","width":12.5,"height":8}
            ]}"""),
            event("assistant", """{"imageSizes":{
                "$sent":{"width":-1,"height":10},
                "$linked":{"width":10},
                "$other":[10,10]
            }}"""),
            event("assistant", """{"imageSizes":[{"width":10,"height":10}]}"""),
        ))
        assertTrue(sizes.isEmpty())
    }

    @Test fun olderEventsStateNothing() {
        val sizes = ImageSizes.of(listOf(
            event("user", """{"text":"old","attachments":[{"id":"$sent","mime":"image/png","name":"a.png"}]}"""),
            event("assistant", """{"text":"![shot](orbit-attachment:$linked)"}"""),
        ))
        assertTrue(sizes.isEmpty())
        assertNull(ImageSizes.lookup(sizes, "orbit-attachment:$sent"))
    }

    @Test fun proseFitsTo300By460WithoutGrowingAndASentImageGrowsTo300By360() {
        fun assertFit(width: Float, height: Float, fit: DpSize) {
            assertEquals(width, fit.width.value, 0.01f)
            assertEquals(height, fit.height.value, 0.01f)
        }
        assertFit(300f, 100f, ImageSizes.fit(1200, 400, inBubble = false))
        assertFit(115f, 460f, ImageSizes.fit(400, 1600, inBubble = false))
        assertFit(120f, 80f, ImageSizes.fit(120, 80, inBubble = false))
        assertFit(300f, 225f, ImageSizes.fit(4000, 3000, inBubble = false))
        assertFit(300f, 200f, ImageSizes.fit(120, 80, inBubble = true))
        assertFit(90f, 360f, ImageSizes.fit(400, 1600, inBubble = true))
    }
}
