package com.fitplan.app

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.os.Build
import android.view.View
import android.view.ViewTreeObserver
import androidx.annotation.RequiresApi
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewManager
import com.facebook.react.uimanager.annotations.ReactProp
import java.lang.ref.WeakReference
import java.util.WeakHashMap
import kotlin.math.roundToInt

class LiquidGlassPackage : ReactPackage {
    @Suppress("OVERRIDE_DEPRECATION")
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> = listOf(ReminderSettingsModule(reactContext), AppUpdateModule(reactContext))

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
        listOf(LiquidLensManager())
}

class LiquidLensManager : SimpleViewManager<View>() {
    override fun getName() = "FitplanLiquidLens"
    override fun createViewInstance(context: ThemedReactContext): View =
        if (Build.VERSION.SDK_INT >= 33) LiquidLensView(context) else View(context)

    private inline fun update(view: View, set: LiquidLensView.() -> Unit) {
        if (Build.VERSION.SDK_INT >= 33 && view is LiquidLensView) {
            view.set()
            view.invalidate()
        }
    }

    @ReactProp(name = "backdropTag", defaultInt = 0)
    fun setBackdropTag(view: View, tag: Int) = update(view) { backdropTag = tag }

    @ReactProp(name = "backdropVersion")
    fun setBackdropVersion(view: View, value: String?) = update(view) { backdropVersion = value.orEmpty() }

    @ReactProp(name = "liveBackdrop", defaultBoolean = false)
    fun setLiveBackdrop(view: View, value: Boolean) = update(view) { changeLiveBackdrop(value) }

    @ReactProp(name = "corner", defaultFloat = 17f)
    fun setCorner(view: View, value: Float) = update(view) { corner = value }

    @ReactProp(name = "refraction", defaultFloat = 30f)
    fun setRefraction(view: View, value: Float) = update(view) { refraction = value }

    @ReactProp(name = "refractionIndex", defaultFloat = 1.46f)
    fun setRefractionIndex(view: View, value: Float) = update(view) { refractionIndex = value }

    @ReactProp(name = "curvature", defaultFloat = 2.65f)
    fun setCurvature(view: View, value: Float) = update(view) { curvature = value }

    @ReactProp(name = "edgeWidth", defaultFloat = 12f)
    fun setEdgeWidth(view: View, value: Float) = update(view) { edgeWidth = value }

    @ReactProp(name = "specular", defaultFloat = .82f)
    fun setSpecular(view: View, value: Float) = update(view) { specular = value }

    @ReactProp(name = "edgeTint")
    fun setEdgeTint(view: View, value: String?) = update(view) {
        edgeTint = value?.let { runCatching { Color.parseColor(it) }.getOrNull() } ?: 0xFF6FA1D1.toInt()
    }

    @ReactProp(name = "blur", defaultFloat = 0f)
    fun setBlur(view: View, value: Float) = update(view) { blur = value }
}

@RequiresApi(33)
private class LiquidLensView(context: Context) : View(context) {
    var backdropTag = 0
        set(value) {
            if (field == value) return
            field = value
            cachedSource = null
        }
    var backdropVersion = ""
    var corner = 17f
    var refraction = 30f
    var refractionIndex = 1.46f
    var curvature = 2.65f
    var edgeWidth = 12f
    var specular = .82f
    var blur = 0f
    var edgeTint = 0xFF6FA1D1.toInt()
    private var liveBackdrop = false
    private var cachedSource: WeakReference<View>? = null

    private val density = resources.displayMetrics.density
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val glassShader by lazy { runCatching { RuntimeShader(GLASS) }.getOrNull() }
    private val lensPosition = IntArray(2)
    private val backdropPosition = IntArray(2)
    private var previousX = Int.MIN_VALUE
    private var previousY = Int.MIN_VALUE
    private var previousWidth = 0
    private var previousHeight = 0
    private var observer: ViewTreeObserver? = null

    private fun backdrop(): View? {
        if (backdropTag <= 0) return null
        cachedSource?.get()?.takeIf { it.isAttachedToWindow && it.id == backdropTag }?.let { return it }
        return rootView.findViewById<View>(backdropTag)?.also { cachedSource = WeakReference(it) }
    }

    private fun updatePosition(source: View) {
        getLocationInWindow(lensPosition)
        source.getLocationInWindow(backdropPosition)
    }

    private fun refreshLiveTexture() {
        backdrop()?.let { textures.remove(it) }
        invalidate()
    }

    private val scrollListener = ViewTreeObserver.OnScrollChangedListener { refreshLiveTexture() }
    private val layoutListener = ViewTreeObserver.OnGlobalLayoutListener { refreshLiveTexture() }

    private val followBackdrop = ViewTreeObserver.OnPreDrawListener {
        backdrop()?.let { source ->
            updatePosition(source)
            val x = lensPosition[0] - backdropPosition[0]
            val y = lensPosition[1] - backdropPosition[1]
            if (x != previousX || y != previousY || source.width != previousWidth || source.height != previousHeight) {
                previousX = x
                previousY = y
                previousWidth = source.width
                previousHeight = source.height
                invalidate()
            }
        }
        true
    }

    fun changeLiveBackdrop(value: Boolean) {
        if (liveBackdrop == value) return
        liveBackdrop = value
        observer?.takeIf { it.isAlive }?.let { setLiveListeners(it, value) }
    }

    private fun setLiveListeners(tree: ViewTreeObserver, active: Boolean) {
        if (active) {
            tree.addOnScrollChangedListener(scrollListener)
            tree.addOnGlobalLayoutListener(layoutListener)
        } else {
            tree.removeOnScrollChangedListener(scrollListener)
            tree.removeOnGlobalLayoutListener(layoutListener)
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        observer = viewTreeObserver.also {
            it.addOnPreDrawListener(followBackdrop)
            if (liveBackdrop) setLiveListeners(it, true)
        }
    }

    override fun onDetachedFromWindow() {
        observer?.takeIf { it.isAlive }?.let {
            it.removeOnPreDrawListener(followBackdrop)
            if (liveBackdrop) setLiveListeners(it, false)
        }
        observer = null
        cachedSource = null
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        // The dock captures a software snapshot of its sibling screen. Embedded lenses only draw on hardware.
        if (!canvas.isHardwareAccelerated || width <= 0 || height <= 0) return
        val source = backdrop() ?: return
        val shader = glassShader ?: return
        val clipHeight = if (liveBackdrop) (244 * density).roundToInt() else source.height
        val texture = textureFor(source, backdropVersion, clipHeight) ?: return
        updatePosition(source)
        val radius = (corner * density).coerceIn(0f, minOf(width, height) / 2f)
        shader.setInputShader("backdrop", texture.shader)
        shader.setFloatUniform("size", width.toFloat(), height.toFloat())
        shader.setFloatUniform("origin",
            (lensPosition[0] - backdropPosition[0]).toFloat(),
            (lensPosition[1] - backdropPosition[1] - texture.top).toFloat())
        shader.setFloatUniform("textureScale", texture.scaleX, texture.scaleY)
        shader.setFloatUniform("radius", radius)
        shader.setFloatUniform("edge", minOf(edgeWidth.coerceIn(1f, 36f) * density, minOf(width, height) * .46f))
        shader.setFloatUniform("strength", refraction.coerceIn(0f, 64f) * density)
        shader.setFloatUniform("refractiveIndex", refractionIndex.coerceIn(1f, 2.5f))
        shader.setFloatUniform("curvature", curvature.coerceIn(.1f, 6f))
        shader.setFloatUniform("specularAmount", specular.coerceIn(0f, 1f))
        shader.setFloatUniform("softness", blur.coerceIn(0f, 12f) * density)
        shader.setFloatUniform("shadeColor", Color.red(edgeTint) / 255f, Color.green(edgeTint) / 255f, Color.blue(edgeTint) / 255f)
        paint.shader = shader
        canvas.drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), radius, radius, paint)
    }

    private data class Texture(val shader: BitmapShader, val width: Int, val height: Int, val top: Int,
        val version: String, val scaleX: Float, val scaleY: Float)

    companion object {
        private val textures = WeakHashMap<View, Texture>()

        private fun textureFor(source: View, version: String, clipHeight: Int): Texture? {
            val width = source.width
            val height = source.height
            if (width <= 0 || height <= 0 || clipHeight <= 0) return null
            val top = (height - clipHeight).coerceAtLeast(0)
            val capturedHeight = height - top
            textures[source]?.takeIf {
                it.width == width && it.height == height && it.top == top && it.version == version
            }?.let { return it }
            val scale = minOf(1f, if (top > 0) 660f / width else 960f / maxOf(width, height))
            val pixelWidth = (width * scale).roundToInt().coerceAtLeast(1)
            val pixelHeight = (capturedHeight * scale).roundToInt().coerceAtLeast(1)
            val bitmap = Bitmap.createBitmap(pixelWidth, pixelHeight, Bitmap.Config.ARGB_8888)
            val scaleX = pixelWidth.toFloat() / width
            val scaleY = pixelHeight.toFloat() / capturedHeight
            try {
                Canvas(bitmap).apply {
                    scale(scaleX, scaleY)
                    translate(0f, -top.toFloat())
                    source.draw(this)
                }
            } catch (_: IllegalArgumentException) {
                return null
            }
            val shader = BitmapShader(bitmap, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
            shader.setFilterMode(BitmapShader.FILTER_MODE_LINEAR)
            return Texture(shader, width, height, top, version, scaleX, scaleY).also { textures[source] = it }
        }

        private const val GLASS = """
            uniform shader backdrop;
            uniform float2 size;
            uniform float2 origin;
            uniform float2 textureScale;
            uniform float radius;
            uniform float edge;
            uniform float strength;
            uniform float refractiveIndex;
            uniform float curvature;
            uniform float specularAmount;
            uniform float softness;
            uniform float3 shadeColor;

            half4 main(float2 p) {
                float2 offset = p - size * 0.5;
                float2 q = abs(offset) - (size * 0.5 - radius);
                float2 outside = max(q, float2(0.0));
                float l = length(outside);
                float distance = l + min(max(q.x, q.y), 0.0) - radius;
                float rim = clamp(1.0 + distance / edge, 0.0, 1.0);
                float2 axis = q.x > q.y ? float2(1.0, 0.0) : float2(0.0, 1.0);
                float2 normal = sign(offset) * (l > 0.01 ? outside / l : axis);
                float incidence = atan(curvature * rim * rim);
                float transmitted = asin(sin(incidence) / refractiveIndex);
                float travel = min(0.54, tan(incidence - transmitted));
                float2 samplePoint = (origin + p - normal * strength * travel) * textureScale;
                half4 scene = backdrop.eval(samplePoint);
                if (softness > 0.1) {
                    float2 stepSize = softness * textureScale;
                    scene = (scene * half(0.40)
                        + backdrop.eval(samplePoint + float2(stepSize.x, 0.0)) * half(0.15)
                        + backdrop.eval(samplePoint - float2(stepSize.x, 0.0)) * half(0.15)
                        + backdrop.eval(samplePoint + float2(0.0, stepSize.y)) * half(0.15)
                        + backdrop.eval(samplePoint - float2(0.0, stepSize.y)) * half(0.15));
                }
                float upper = max(0.0, dot(normal, float2(-0.64, -0.77)));
                float lower = max(0.0, dot(normal, float2(0.64, 0.77)));
                float bevel = smoothstep(0.16, 0.96, rim);
                float spec = bevel * specularAmount * (0.035 + 0.46 * upper * upper);
                float shade = bevel * 0.23 * lower * lower;
                float moved = max(bevel * 0.86, min(0.74, softness * 0.085));
                return half4(0.98, 0.99, 1.0, 1.0) * half(spec)
                    + half4(half3(shadeColor), 1.0) * half(shade)
                    + scene * half(moved * (1.0 - spec - shade));
            }
        """
    }
}
