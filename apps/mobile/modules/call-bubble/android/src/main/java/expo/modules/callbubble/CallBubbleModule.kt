package expo.modules.callbubble

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/** What the bubble and the call notification show. */
class BubbleState : Record {
  @Field var title: String = ""
  @Field var avatarUrl: String? = null
  @Field var initials: String = "?"
  @Field var muted: Boolean = false
  @Field var deafened: Boolean = false
  @Field var speaking: Boolean = false
  @Field var ptt: Boolean = false
}

/** Bubble / notification buttons → JS ("leave", "mute", "deafen", "pttDown", "pttUp"). */
object CallBubbleBridge {
  @Volatile var listener: ((String) -> Unit)? = null
  fun emit(action: String) {
    listener?.invoke(action)
  }
}

class CallBubbleModule : Module() {
  private val context
    get() = requireNotNull(appContext.reactContext) { "No React context" }

  override fun definition() = ModuleDefinition {
    Name("CallBubble")
    Events("onAction")

    OnCreate {
      CallBubbleBridge.listener = { action -> sendEvent("onAction", mapOf("action" to action)) }
    }
    OnDestroy {
      CallBubbleBridge.listener = null
    }

    Function("canDrawOverlays") { Settings.canDrawOverlays(context) }

    Function("openOverlaySettings") {
      val intent = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${context.packageName}"))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
    }

    Function("start") { state: BubbleState -> CallBubbleService.start(context, state) }
    Function("update") { state: BubbleState -> CallBubbleService.update(context, state) }
    Function("setBubbleVisible") { visible: Boolean -> CallBubbleService.setBubbleVisible(context, visible) }
    Function("stop") { CallBubbleService.stop(context) }
  }
}
