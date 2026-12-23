package expo.modules.sociopush

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner

/**
 * Posts Socio's pushes natively, so delivery doesn't need a running JavaScript bridge (../../README.md,
 * Messaging service). After T3 Code's AgentNotifications (vendor/t3code/SYNC.md, Ported): the seen-id
 * history that drops retries, the screen check through ProcessLifecycleOwner, the channels and the
 * launcher's content intent. What it shows is PushMessages'.
 */
object PushNotifier {
  private const val LOG = "SocioPush"
  /** The notify() tag of every Socio notification, so no other library's id collides with ours. */
  const val TAG = "socio.push"
  const val SUMMARY_TAG = "socio.push.summary"
  /**
   * An approval's notifications (the payload's tag `approval:<id>`, its waiting push and its settled push)
   * go under one key per workspace and tag instead of one per message: the notify() tag
   * `socio.push.tagged:<workspace id>:<tag>` (a workspace id holds no ":"), so the settled push replaces
   * the waiting one, and the app clears it once it is settled (`deliveredTags`, `cancelTag`).
   */
  const val TAGGED_PREFIX = "socio.push.tagged:"
  const val APPROVAL_TOPIC = "approval:"
  /** The launcher intent's extra: a token PushStore maps to the tap's target. */
  const val EXTRA_TAP = "expo.modules.sociopush.TAP"

  /** The chat on screen, as JavaScript reports it (`setScreen`); pushes for it aren't shown while the app is in front. */
  @Volatile private var screen: Pair<String, String>? = null

  fun setScreen(workspaceId: String?, path: String?) {
    screen = if (workspaceId != null && path != null) workspaceId to path else null
  }

  /**
   * Told each workspace and tag a notification kept under its tag (an approval's) was just posted
   * under, while JavaScript listens (the module's `onDelivered`), so the app's cleanup can clear a
   * settled push that came after it last looked. Called on the poster's thread.
   */
  @Volatile private var delivered: ((workspaceId: String, tag: String) -> Unit)? = null

  fun setDeliveredListener(listener: ((workspaceId: String, tag: String) -> Unit)?) {
    delivered = listener
  }

  /** Mentions and room activity (high), socios' reports (default). Made at app start (SocioPushPackage), before any prompt. */
  fun createChannels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    context.getSystemService(NotificationManager::class.java).createNotificationChannels(
      listOf(
        NotificationChannel(
          PushMessages.MESSAGES_CHANNEL,
          "Mentions and room activity",
          NotificationManager.IMPORTANCE_HIGH,
        ),
        NotificationChannel(PushMessages.REPORTS_CHANNEL, "Reports from socios", NotificationManager.IMPORTANCE_DEFAULT),
      ),
    )
  }

  /**
   * One FCM data message the relay sent (`{s, p}` or `{s, g}`). Under the class's lock, so a retry
   * racing its original is dropped. A push that comes while notifications are off isn't consumed: a
   * retry after the person allows them still shows (T3 Code's rule).
   */
  @Synchronized
  fun receive(
    context: Context,
    data: Map<String, String>,
    messageId: String?,
    source: PushSource = PushStore.get(context),
    nowMs: Long = System.currentTimeMillis(),
  ) {
    if (!PushMessages.isOurs(data) || !canPost(context)) return
    val id = PushMessages.dedupeId(data, messageId)
    if (id != null && !source.markSeen(id)) return

    val outcome = PushMessages.map(data, source, nowMs)
    val content =
      when (outcome) {
        is PushOutcome.RelayGeneric -> {
          Log.i(LOG, "the relay's text shows: ${outcome.reason}")
          outcome.content
        }
        is PushOutcome.Show -> outcome.content
      }
    val target = content.target
    if (content.inbox && target != null) {
      try {
        source.writeInbox(target.workspaceId, target.link, target.tag, nowMs)
      } catch (error: Exception) {
        Log.e(LOG, "inbox file not written: ${error.javaClass.simpleName}")
      }
    }
    if (target != null && onScreen(target)) return
    val key = taggedKey(target)
    val posted = post(context, source, content, key ?: TAG, (key ?: id ?: java.util.UUID.randomUUID().toString()).hashCode())
    val tag = target?.tag
    if (posted && key != null && target != null && tag != null) {
      try {
        delivered?.invoke(target.workspaceId, tag)
      } catch (error: Exception) {
        Log.w(LOG, "the delivered listener failed: ${error.javaClass.simpleName}")
      }
    }
  }

  /** The notify() tag of a push kept under its tag (an approval's), or null for one under its own id. */
  fun taggedKey(target: PushTarget?): String? {
    val tag = target?.tag ?: return null
    return if (tag.startsWith(APPROVAL_TOPIC)) "$TAGGED_PREFIX${target.workspaceId}:$tag" else null
  }

  /** The notifications on show that are kept under a tag (approvals'): each one's workspace and tag. */
  fun deliveredTags(context: Context): List<Pair<String, String>> =
    context.getSystemService(NotificationManager::class.java).activeNotifications.mapNotNull { shown ->
      val key = shown.tag?.takeIf { it.startsWith(TAGGED_PREFIX) }?.removePrefix(TAGGED_PREFIX) ?: return@mapNotNull null
      val split = key.indexOf(':')
      if (split <= 0 || split == key.length - 1) null else key.substring(0, split) to key.substring(split + 1)
    }.distinct()

  /** Clears the workspace's notification kept under `tag` (an approval's) and its group's summary. */
  fun cancelTag(context: Context, workspaceId: String, tag: String) {
    val key = taggedKey(PushTarget(workspaceId, "/", tag)) ?: return
    val manager = NotificationManagerCompat.from(context)
    manager.cancel(key, key.hashCode())
    manager.cancel(SUMMARY_TAG, "$workspaceId:$tag".hashCode())
  }

  private fun onScreen(target: PushTarget): Boolean {
    val shown = screen ?: return false
    return shown.first == target.workspaceId &&
      shown.second == target.link &&
      ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
  }

  private fun canPost(context: Context): Boolean {
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
    return Build.VERSION.SDK_INT < 33 ||
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
      PackageManager.PERMISSION_GRANTED
  }

  /** Posts it; false when the system refused it. */
  private fun post(context: Context, source: PushSource, content: PushContent, tag: String, id: Int): Boolean {
    createChannels(context)
    val tap = content.target?.let { source.putTap(it) }
    val publicText =
      if (content.workspaceName.isNotEmpty()) "New message in ${content.workspaceName}" else PushMessages.GENERIC_BODY
    val public = base(context, content.channel)
      .setContentTitle(PushMessages.GENERIC_TITLE)
      .setContentText(publicText)
      .build()
    val builder = base(context, content.channel)
      .setContentTitle(content.title)
      .setContentText(content.body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(content.body))
      .setSubText(content.subText)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(public)
      .setAutoCancel(true)
      .setContentIntent(contentIntent(context, tap, id))
    // Each message under its own id, grouped per conversation: a second mention never replaces the first.
    // An approval's two pushes share one key (`taggedKey`): the settled one replaces the waiting one.
    content.group?.let { builder.setGroup(it).setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN) }
    val manager = NotificationManagerCompat.from(context)
    try {
      manager.notify(tag, id, builder.build())
      content.group?.let { group ->
        val summary = base(context, content.channel)
          .setContentTitle(content.workspaceName.ifEmpty { PushMessages.GENERIC_TITLE })
          .setContentText(PushMessages.GENERIC_BODY)
          .setSubText(content.subText)
          .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
          .setPublicVersion(public)
          .setGroup(group)
          .setGroupSummary(true)
          .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
          .setAutoCancel(true)
          .setContentIntent(contentIntent(context, null, group.hashCode()))
          .build()
        manager.notify(SUMMARY_TAG, group.hashCode(), summary)
      }
    } catch (error: SecurityException) {
      Log.w(LOG, "notifications aren't allowed")
      return false
    }
    return true
  }

  // The badge (the notification count) is never set here: the app sets it from its own counts.
  private fun base(context: Context, channel: String): NotificationCompat.Builder {
    val icon = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
    val color = context.resources.getIdentifier("notification_icon_color", "color", context.packageName)
    return NotificationCompat.Builder(context, channel)
      .setSmallIcon(if (icon != 0) icon else android.R.drawable.ic_dialog_info)
      .apply { if (color != 0) setColor(ContextCompat.getColor(context, color)) }
      .setPriority(
        if (channel == PushMessages.MESSAGES_CHANNEL) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT,
      )
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
  }

  /**
   * The launcher activity, explicitly, never a VIEW URL: only this token goes with it, and the module
   * hands JavaScript the target PushStore kept under it (`takeLaunchTap`, `onTap`). A token another app
   * makes up names nothing.
   */
  private fun contentIntent(context: Context, tap: String?, id: Int): PendingIntent? {
    val intent = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    if (tap != null) intent.putExtra(EXTRA_TAP, tap)
    return PendingIntent.getActivity(
      context,
      id,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }
}
