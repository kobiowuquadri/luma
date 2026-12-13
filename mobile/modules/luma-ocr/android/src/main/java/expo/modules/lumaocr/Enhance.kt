package expo.modules.lumaocr

import android.graphics.Bitmap
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * On-device clean-up for hard pages: handwriting, pencil, blue ink on lined
 * paper, and photos with shadows or uneven light. Nothing leaves the phone.
 *
 * The page's paper is estimated from a small copy of the photo with the ink
 * removed (a maximum filter keeps the bright paper and drops thin dark
 * strokes), then each pixel is divided by that estimate. This flattens
 * shadows and tinted paper. The result is stretched so the darkest writing
 * becomes black and the paper becomes white.
 */
object Enhance {
  /** How much smaller the paper estimate is than the photo. */
  private const val SHRINK = 8

  /** Radius, in small-copy pixels, of the filter that removes ink. */
  private const val INK_RADIUS = 3

  /** Radius, in small-copy pixels, of the blur that smooths the estimate. */
  private const val SMOOTH_RADIUS = 4

  /** A greyscale, high-contrast copy of [src] at the same size. The caller recycles it. */
  fun document(src: Bitmap): Bitmap {
    val w = src.width
    val h = src.height
    val sw = max(1, w / SHRINK)
    val sh = max(1, h / SHRINK)

    // 1. Paper estimate on a small copy.
    val small = Bitmap.createScaledBitmap(src, sw, sh, true)
    val smallPixels = IntArray(sw * sh)
    small.getPixels(smallPixels, 0, sw, 0, 0, sw, sh)
    if (small != src) small.recycle()
    val paper = boxBlur(maxFilter(FloatArray(sw * sh) { luminance(smallPixels[it]) }, sw, sh, INK_RADIUS), sw, sh, SMOOTH_RADIUS)

    // Column lookups for bilinear sampling of the estimate.
    val sx = sw.toFloat() / w
    val x0s = IntArray(w)
    val x1s = IntArray(w)
    val txs = FloatArray(w)
    for (x in 0 until w) {
      val fx = ((x + 0.5f) * sx - 0.5f).coerceIn(0f, (sw - 1).toFloat())
      x0s[x] = fx.toInt()
      x1s[x] = min(x0s[x] + 1, sw - 1)
      txs[x] = fx - x0s[x]
    }
    val sy = sh.toFloat() / h
    val row = IntArray(w)
    val bgRow = FloatArray(w)

    fun background(y: Int) {
      val fy = ((y + 0.5f) * sy - 0.5f).coerceIn(0f, (sh - 1).toFloat())
      val y0 = fy.toInt()
      val y1 = min(y0 + 1, sh - 1)
      val ty = fy - y0
      val r0 = y0 * sw
      val r1 = y1 * sw
      for (x in 0 until w) {
        val tx = txs[x]
        val top = paper[r0 + x0s[x]] * (1 - tx) + paper[r0 + x1s[x]] * tx
        val bottom = paper[r1 + x0s[x]] * (1 - tx) + paper[r1 + x1s[x]] * tx
        bgRow[x] = max(top * (1 - ty) + bottom * ty, 0.04f)
      }
    }

    // 2. Levels from a sample of the flattened page: the darkest writing
    //    (1st percentile) becomes black, the paper (median) becomes white.
    val hist = IntArray(256)
    var count = 0
    var y = 0
    while (y < h) {
      src.getPixels(row, 0, w, 0, y, w, 1)
      background(y)
      var x = 0
      while (x < w) {
        val v = min(luminance(row[x]) / bgRow[x], 1f)
        hist[(v * 255f).roundToInt()]++
        count++
        x += 4
      }
      y += 4
    }
    val paperLevel = percentile(hist, count, 0.5f)
    val white = max(paperLevel * 0.95f, 0.3f)
    // A blank or nearly blank page keeps gentle contrast instead of turning noise into ink.
    val black = min(percentile(hist, count, 0.01f), white - 0.2f).coerceAtLeast(0f)
    val range = max(white - black, 0.05f)

    // 3. Write the clean copy row by row.
    val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    for (yy in 0 until h) {
      src.getPixels(row, 0, w, 0, yy, w, 1)
      background(yy)
      for (x in 0 until w) {
        val v = luminance(row[x]) / bgRow[x]
        val g = (((v - black) / range).coerceIn(0f, 1f) * 255f).roundToInt()
        row[x] = (0xFF shl 24) or (g shl 16) or (g shl 8) or g
      }
      out.setPixels(row, 0, w, 0, yy, w, 1)
    }
    return out
  }

  private fun luminance(p: Int): Float {
    val r = (p shr 16) and 0xFF
    val g = (p shr 8) and 0xFF
    val b = p and 0xFF
    return (r * 0.299f + g * 0.587f + b * 0.114f) / 255f
  }

  /** The value below which [fraction] of the counted samples fall, from 0 to 1. */
  private fun percentile(hist: IntArray, count: Int, fraction: Float): Float {
    if (count == 0) return 1f
    val target = (count * fraction).toInt()
    var seen = 0
    for (i in hist.indices) {
      seen += hist[i]
      if (seen > target) return i / 255f
    }
    return 1f
  }

  /** Separable square maximum filter: keeps paper, removes strokes thinner than the window. */
  private fun maxFilter(src: FloatArray, w: Int, h: Int, r: Int): FloatArray {
    val tmp = FloatArray(src.size)
    for (y in 0 until h) {
      val base = y * w
      for (x in 0 until w) {
        var m = 0f
        for (k in max(0, x - r)..min(w - 1, x + r)) m = max(m, src[base + k])
        tmp[base + x] = m
      }
    }
    val out = FloatArray(src.size)
    for (x in 0 until w) {
      for (y in 0 until h) {
        var m = 0f
        for (k in max(0, y - r)..min(h - 1, y + r)) m = max(m, tmp[k * w + x])
        out[y * w + x] = m
      }
    }
    return out
  }

  /** Separable box blur that averages only the pixels inside the image. */
  private fun boxBlur(src: FloatArray, w: Int, h: Int, r: Int): FloatArray {
    val tmp = FloatArray(src.size)
    for (y in 0 until h) {
      val base = y * w
      for (x in 0 until w) {
        var sum = 0f
        var n = 0
        for (k in max(0, x - r)..min(w - 1, x + r)) {
          sum += src[base + k]
          n++
        }
        tmp[base + x] = sum / n
      }
    }
    val out = FloatArray(src.size)
    for (x in 0 until w) {
      for (y in 0 until h) {
        var sum = 0f
        var n = 0
        for (k in max(0, y - r)..min(h - 1, y + r)) {
          sum += tmp[k * w + x]
          n++
        }
        out[y * w + x] = sum / n
      }
    }
    return out
  }
}
