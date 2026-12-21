package dev.hinacode.composereditor

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.os.PersistableBundle
import android.text.TextPaint
import android.text.style.BackgroundColorSpan
import android.text.style.ForegroundColorSpan
import android.graphics.Typeface
import android.text.style.ReplacementSpan
import android.text.style.StyleSpan
import android.text.style.TtsSpan
import android.text.style.UnderlineSpan
import androidx.core.graphics.PathParser

/** Every span this editor adds carries this marker, so the next decoration pass removes exactly its own spans. */
internal interface Decoration

internal class TokenColorSpan(color: Int) : ForegroundColorSpan(color), Decoration

internal class FontStyleSpan(style: Int) : StyleSpan(style), Decoration {
  companion object {
    val bold get() = FontStyleSpan(Typeface.BOLD)
    val italic get() = FontStyleSpan(Typeface.ITALIC)
  }
}

internal class LinkUnderlineSpan : UnderlineSpan(), Decoration

internal class CodeBackgroundSpan(color: Int) : BackgroundColorSpan(color), Decoration

/** Spans a whole chip. The editor paints the pill behind it in `onDraw`, across line breaks too. */
internal class ChipSpan(val background: Int) : Decoration

/**
 * An icon's paths, and the bitmaps they rasterize to. Stroked paths are rasterized again on every frame, and the
 * caret redraws the field twice a second, so each chip draws a cached bitmap instead.
 */
class ChipIcon(paths: List<Pair<String, Boolean>>) {
  private val shapes: List<Pair<Path, Boolean>> = paths.map { (d, fill) -> PathParser.createPathFromPathData(d) to fill }
  private val bitmaps = HashMap<Pair<Int, Int>, Bitmap>()

  internal fun bitmap(sizePx: Int, color: Int): Bitmap =
    bitmaps.getOrPut(sizePx to color) {
      val bitmap = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
      val canvas = Canvas(bitmap)
      val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        strokeWidth = ICON_STROKE
        this.color = color
      }
      val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        this.color = color
      }
      canvas.scale(sizePx / ICON_GRID, sizePx / ICON_GRID)
      for ((path, filled) in shapes) {
        if (filled) canvas.drawPath(path, fill)
        canvas.drawPath(path, stroke)
      }
      bitmap
    }

  private companion object {
    const val ICON_GRID = 24f
    const val ICON_STROKE = 2.4f
  }
}

/**
 * Draws a chip's icon in place of its first character, the `/` or `$` trigger, as the desktop's chip does.
 * The character stays in the text, so copying and sending see the token the user typed.
 */
internal class ChipIconSpan(private val icon: ChipIcon, private val color: Int) : ReplacementSpan(), Decoration {
  private val blit = Paint(Paint.FILTER_BITMAP_FLAG)

  private fun iconSize(paint: Paint) = paint.textSize * 0.9f

  override fun getSize(paint: Paint, text: CharSequence, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
    if (fm != null) paint.getFontMetricsInt(fm)
    return (iconSize(paint) + paint.textSize * 0.2f).toInt()
  }

  override fun draw(
    canvas: Canvas,
    text: CharSequence,
    start: Int,
    end: Int,
    x: Float,
    top: Int,
    y: Int,
    bottom: Int,
    paint: Paint,
  ) {
    val size = iconSize(paint).toInt()
    val metrics = paint.fontMetrics
    val centerY = y + (metrics.ascent + metrics.descent) / 2
    canvas.drawBitmap(icon.bitmap(size, color), x, centerY - size / 2f, blit)
  }
}

/**
 * Draws a whole mention token as one chip holding its icon and label, like the desktop's mention chip. The token stays
 * in the text for sending, but none of its characters are drawn, and the line breaker keeps the chip on one line.
 */
internal class MentionSpan(
  private val icon: ChipIcon?,
  private val label: String,
  private val color: Int,
  private val background: Int,
  private val inset: Float,
  private val radius: Float,
) : ReplacementSpan(), Decoration {
  private val blit = Paint(Paint.FILTER_BITMAP_FLAG)
  private val pill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val labelPaint = TextPaint(Paint.ANTI_ALIAS_FLAG)
  private val bounds = RectF()

  private fun iconSize(paint: Paint) = paint.textSize * 0.9f

  private fun labelLeft(paint: Paint) = if (icon == null) 0f else iconSize(paint) + paint.textSize * 0.2f

  private fun boldPaint(paint: Paint): TextPaint {
    labelPaint.set(paint)
    labelPaint.typeface = Typeface.create(paint.typeface, Typeface.BOLD)
    labelPaint.color = color
    return labelPaint
  }

  override fun getSize(paint: Paint, text: CharSequence, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
    if (fm != null) paint.getFontMetricsInt(fm)
    return (labelLeft(paint) + boldPaint(paint).measureText(label) + 2 * inset).toInt()
  }

  override fun draw(
    canvas: Canvas,
    text: CharSequence,
    start: Int,
    end: Int,
    x: Float,
    top: Int,
    y: Int,
    bottom: Int,
    paint: Paint,
  ) {
    val metrics = paint.fontMetrics
    pill.color = background
    bounds.set(x, y + metrics.ascent, x + getSize(paint, text, start, end, null), y + metrics.descent)
    canvas.drawRoundRect(bounds, radius, radius, pill)
    if (icon != null) {
      val size = iconSize(paint).toInt()
      val centerY = y + (metrics.ascent + metrics.descent) / 2
      canvas.drawBitmap(icon.bitmap(size, color), x + inset, centerY - size / 2f, blit)
    }
    canvas.drawText(label, x + inset + labelLeft(paint), y.toFloat(), boldPaint(paint))
  }
}

/** Has TalkBack read a mention as `@` and its label rather than the token's characters. */
internal class MentionSpeechSpan(label: String) :
  TtsSpan(TYPE_TEXT, PersistableBundle().apply { putString(ARG_TEXT, "@$label") }),
  Decoration
