package io.github.shadowuta.multica.preview.focus

import org.junit.Assert.assertEquals
import org.junit.Test

class ImageViewportTest {
  @Test fun fitZoomAndPanRespectImageEdges() {
    val view = ImageViewport()
    view.resize(100, 200, 200, 100)
    assertEquals(.5f, view.scale, .01f)
    assertEquals(75f, view.top, .01f)
    view.zoomTo(4f, 25f, 100f)
    assertEquals(-75f, view.left, .01f)
    assertEquals(0f, view.top, .01f)
    view.pan(-2000f, 400f)
    assertEquals(-300f, view.left, .01f)
    assertEquals(0f, view.top, .01f)
    view.zoomTo(100f)
    assertEquals(8f, view.zoom, .01f)
    view.zoomTo(-1f)
    assertEquals(1f, view.zoom, .01f)
    assertEquals(0f, view.left, .01f)
    assertEquals(75f, view.top, .01f)
  }

  @Test fun rotationPreservesZoomAndVisibleImageCenter() {
    val view = ImageViewport()
    view.resize(400, 600, 1000, 1000)
    view.zoomTo(3f)
    view.pan(80f, 45f)
    val x = (200f - view.left) / view.scale
    val y = (300f - view.top) / view.scale
    view.resize(600, 400, 1000, 1000)
    assertEquals(3f, view.zoom, .01f)
    assertEquals(x, (300f - view.left) / view.scale, .01f)
    assertEquals(y, (200f - view.top) / view.scale, .01f)
  }
}
