package expo.modules.callbubble

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Outline
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewOutlineProvider
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.abs

/**
 * Foreground service for an ongoing call:
 *  - keeps the call alive while the app is in the background (Android stops background
 *    microphone / audio otherwise), with a notification that has Mute and Leave;
 *  - optionally draws a bubble over other apps showing whoever spoke last. Tap it for
 *    small round buttons (leave, mute, deafen, open the app, hold-to-talk); tap again to close.
 */
class CallBubbleService : Service() {
  companion object {
    private const val CHANNEL_ID = "zz_call"
    private const val NOTIFICATION_ID = 4711
    private const val ACTION_MUTE = "expo.modules.callbubble.MUTE"
    private const val ACTION_LEAVE = "expo.modules.callbubble.LEAVE"

    @Volatile private var state = BubbleState()
    @Volatile private var bubbleWanted = false
    @Volatile private var instance: CallBubbleService? = null

    fun start(context: Context, s: BubbleState) {
      state = s
      val intent = Intent(context, CallBubbleService::class.java)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent) else context.startService(intent)
    }

    fun update(context: Context, s: BubbleState) {
      state = s
      instance?.refresh()
    }

    fun setBubbleVisible(context: Context, visible: Boolean) {
      bubbleWanted = visible
      instance?.refresh()
    }

    fun stop(context: Context) {
      bubbleWanted = false
      context.stopService(Intent(context, CallBubbleService::class.java))
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private var wm: WindowManager? = null
  private var root: LinearLayout? = null
  private var bubble: FrameLayout? = null
  private var avatar: ImageView? = null
  private var initialsView: TextView? = null
  private var actions: LinearLayout? = null
  private var params: WindowManager.LayoutParams? = null
  private var expanded = false
  private var onRight = true
  private var shownAvatarUrl: String? = null
  private val avatarCache = HashMap<String, Bitmap>()

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    instance = this
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(CHANNEL_ID, "Ongoing call", NotificationManager.IMPORTANCE_LOW)
      channel.setShowBadge(false)
      getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_MUTE -> CallBubbleBridge.emit("mute")
      ACTION_LEAVE -> CallBubbleBridge.emit("leave")
    }
    val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
    } else 0
    try {
      ServiceCompat.startForeground(this, NOTIFICATION_ID, buildNotification(), type)
    } catch (e: Exception) {
      // E.g. Android 14 refuses the microphone type when started from the background: fall back to media playback.
      ServiceCompat.startForeground(this, NOTIFICATION_ID, buildNotification(), if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0)
    }
    refresh()
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    removeBubble()
    instance = null
    super.onDestroy()
  }

  // ------------------------------------------------------------ notification

  private fun pending(action: String, code: Int): PendingIntent =
    PendingIntent.getService(this, code, Intent(this, CallBubbleService::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

  private fun openAppIntent(): PendingIntent? {
    val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return null
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
    return PendingIntent.getActivity(this, 3, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  private fun buildNotification(): Notification {
    val s = state
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle(if (s.muted) "In a call · muted" else "In a call")
      .setContentText(s.title)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setContentIntent(openAppIntent())
      .addAction(0, if (s.muted) "Unmute" else "Mute", pending(ACTION_MUTE, 1))
      .addAction(0, "Leave", pending(ACTION_LEAVE, 2))
      .build()
  }

  // ------------------------------------------------------------ bubble

  /** Applies the latest state to the notification and the bubble (main thread). */
  fun refresh() {
    main.post {
      getSystemService(NotificationManager::class.java)?.notify(NOTIFICATION_ID, buildNotification())
      if (bubbleWanted && Settings.canDrawOverlays(this)) showBubble() else removeBubble()
    }
  }

  private fun dp(v: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, resources.displayMetrics).toInt()

  private fun circle(color: Int, strokeColor: Int = Color.TRANSPARENT, stroke: Int = 0) = GradientDrawable().apply {
    shape = GradientDrawable.OVAL
    setColor(color)
    if (stroke > 0) setStroke(stroke, strokeColor)
  }

  @SuppressLint("ClickableViewAccessibility")
  private fun showBubble() {
    if (root == null) createBubble()
    val s = state
    bubble?.background = circle(Color.parseColor("#2b2d31"), if (s.speaking) Color.parseColor("#23a55a") else Color.parseColor("#2b2d31"), dp(3f))
    initialsView?.text = s.initials
    loadAvatar(s.avatarUrl)
    renderActions()
  }

  @SuppressLint("ClickableViewAccessibility")
  private fun createBubble() {
    val windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
    wm = windowManager
    val size = dp(60f)
    val b = FrameLayout(this).apply {
      contentDescription = "Call bubble"
      elevation = dp(8f).toFloat()
    }
    val initials = TextView(this).apply {
      setTextColor(Color.WHITE)
      textSize = 20f
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
    }
    val img = ImageView(this).apply {
      scaleType = ImageView.ScaleType.CENTER_CROP
      clipToOutline = true
      outlineProvider = object : ViewOutlineProvider() {
        override fun getOutline(view: View, outline: Outline) = outline.setOval(0, 0, view.width, view.height)
      }
    }
    val inset = dp(4f)
    b.addView(initials, FrameLayout.LayoutParams(size, size))
    b.addView(img, FrameLayout.LayoutParams(size - inset * 2, size - inset * 2).apply { gravity = Gravity.CENTER })
    val act = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      visibility = View.GONE
      setPadding(dp(8f), 0, dp(8f), 0)
    }
    val r = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      layoutDirection = View.LAYOUT_DIRECTION_RTL // starts on the right edge: buttons open to the left
    }
    r.addView(b, LinearLayout.LayoutParams(size, size))
    r.addView(act)

    val dm = resources.displayMetrics
    val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE
    val p = WindowManager.LayoutParams(
      WindowManager.LayoutParams.WRAP_CONTENT,
      WindowManager.LayoutParams.WRAP_CONTENT,
      type,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
      PixelFormat.TRANSLUCENT,
    ).apply {
      gravity = Gravity.TOP or Gravity.START
      x = dm.widthPixels - size - dp(8f)
      y = (dm.heightPixels * 0.55).toInt()
    }

    // Drag the bubble; a tap (no real movement) opens / closes the buttons.
    val slop = ViewConfiguration.get(this).scaledTouchSlop
    var downX = 0f
    var downY = 0f
    var startX = 0
    var startY = 0
    var moved = false
    b.setOnTouchListener { _, e ->
      when (e.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downX = e.rawX; downY = e.rawY; startX = p.x; startY = p.y; moved = false
          true
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = e.rawX - downX
          val dy = e.rawY - downY
          if (!moved && abs(dx) + abs(dy) > slop) {
            moved = true
            if (expanded) setExpanded(false)
          }
          if (moved) {
            p.x = startX + dx.toInt()
            p.y = (startY + dy.toInt()).coerceIn(0, dm.heightPixels - size)
            windowManager.updateViewLayout(r, p)
          }
          true
        }
        MotionEvent.ACTION_UP -> {
          if (!moved) setExpanded(!expanded) else snapToEdge()
          true
        }
        else -> false
      }
    }

    root = r
    bubble = b
    avatar = img
    initialsView = initials
    actions = act
    params = p
    windowManager.addView(r, p)
  }

  private fun snapToEdge() {
    val r = root ?: return
    val p = params ?: return
    val dm = resources.displayMetrics
    val size = dp(60f)
    onRight = p.x + size / 2 > dm.widthPixels / 2
    r.layoutDirection = if (onRight) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
    val target = if (onRight) dm.widthPixels - size - dp(8f) else dp(8f)
    ValueAnimator.ofInt(p.x, target).apply {
      duration = 180
      addUpdateListener {
        p.x = it.animatedValue as Int
        if (root != null) wm?.updateViewLayout(r, p)
      }
      start()
    }
  }

  private fun setExpanded(open: Boolean) {
    expanded = open
    renderActions()
    val r = root ?: return
    val p = params ?: return
    // On the right edge the panel grows to the left: keep the bubble where it was.
    r.post {
      if (root == null) return@post
      if (onRight) {
        p.x = resources.displayMetrics.widthPixels - r.width - dp(8f)
        wm?.updateViewLayout(r, p)
      }
    }
  }

  @SuppressLint("ClickableViewAccessibility")
  private fun renderActions() {
    val act = actions ?: return
    act.removeAllViews()
    act.visibility = if (expanded) View.VISIBLE else View.GONE
    if (!expanded) return
    val s = state
    fun btn(label: String, glyph: String, bg: Int, onTap: (() -> Unit)?, hold: Boolean = false): View {
      val v = TextView(this).apply {
        text = glyph
        textSize = 18f
        gravity = Gravity.CENTER
        background = circle(bg)
        contentDescription = label
        elevation = dp(6f).toFloat()
      }
      if (hold) {
        v.setOnTouchListener { view, e ->
          when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> { view.background = circle(Color.parseColor("#23a55a")); CallBubbleBridge.emit("pttDown"); true }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> { view.background = circle(bg); CallBubbleBridge.emit("pttUp"); true }
            else -> false
          }
        }
      } else v.setOnClickListener { onTap?.invoke() }
      return v
    }
    val dark = Color.parseColor("#383a40")
    val buttons = mutableListOf(
      btn("Leave call", "📵", Color.parseColor("#da373c"), { CallBubbleBridge.emit("leave") }),
      btn(if (s.muted) "Unmute" else "Mute", if (s.muted) "🔇" else "🎙️", if (s.muted) Color.WHITE else dark, { CallBubbleBridge.emit("mute") }),
      btn(if (s.deafened) "Undeafen" else "Deafen", if (s.deafened) "🙉" else "🎧", if (s.deafened) Color.WHITE else dark, { CallBubbleBridge.emit("deafen") }),
    )
    if (s.ptt && !s.muted) buttons.add(btn("Hold to talk", "🗣️", dark, null, hold = true))
    // The app's own icon opens ZirZirCord.
    val appIcon = ImageView(this).apply {
      setImageDrawable(packageManager.getApplicationIcon(packageName))
      background = circle(dark)
      contentDescription = "Open ZirZirCord"
      setPadding(dp(6f), dp(6f), dp(6f), dp(6f))
      elevation = dp(6f).toFloat()
      setOnClickListener {
        packageManager.getLaunchIntentForPackage(packageName)?.let {
          it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
          startActivity(it)
        }
        setExpanded(false)
      }
    }
    buttons.add(appIcon)
    val b = dp(44f)
    for (v in buttons) act.addView(v, LinearLayout.LayoutParams(b, b).apply { marginStart = dp(4f); marginEnd = dp(4f) })
  }

  private fun loadAvatar(url: String?) {
    val img = avatar ?: return
    if (url == shownAvatarUrl) return
    shownAvatarUrl = url
    if (url == null) {
      img.setImageDrawable(null)
      return
    }
    avatarCache[url]?.let {
      img.setImageBitmap(it)
      return
    }
    img.setImageDrawable(null)
    Thread {
      val bmp = try {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.instanceFollowRedirects = true
        conn.connectTimeout = 8000
        conn.readTimeout = 8000
        conn.inputStream.use { BitmapFactory.decodeStream(it) }
      } catch (e: Exception) {
        null
      }
      if (bmp != null) main.post {
        avatarCache[url] = bmp
        if (shownAvatarUrl == url) avatar?.setImageBitmap(bmp)
      }
    }.start()
  }

  private fun removeBubble() {
    val r = root ?: return
    try {
      wm?.removeView(r)
    } catch (_: Exception) {}
    root = null
    bubble = null
    avatar = null
    initialsView = null
    actions = null
    params = null
    expanded = false
    shownAvatarUrl = null
  }
}
