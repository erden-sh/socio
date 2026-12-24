package expo.modules.sociodevice

import android.app.Activity
import android.util.Log
import androidx.fragment.app.DialogFragment
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity
import androidx.fragment.app.FragmentManager
import java.lang.ref.WeakReference

// The app lock's cover on Android is a view over the activity's root (src/screens/cover-layer.tsx),
// and a DialogFragment draws in a window of its own, above the activity and so above the cover:
// React Native's Alert (DialogModule's AlertFragment) and the date picker
// (@react-native-community/datetimepicker's dialog fragments). While the cover is closed, they are
// hidden (`Dialog.hide()`, the decor view GONE: the window stays, shows nothing and takes no input),
// never dismissed, so no callback runs and each comes back as it was when the cover opens
// (socio-179, src/platform/cover-dialogs.ts). DialogFragment does the same itself as its activity
// stops (`onStop` hides, `onStart` shows again), which is also why one that starts while covered
// (a new alert, or a hidden one whose activity comes back from the background) is hidden again
// from the fragment lifecycle callbacks. The native menus' popups are dismissed as the cover closes
// (socio-181, Menus.kt).
object Dialogs {
  private var activity: WeakReference<FragmentActivity>? = null
  private val hidden = mutableListOf<WeakReference<DialogFragment>>()

  private val starts =
    object : FragmentManager.FragmentLifecycleCallbacks() {
      override fun onFragmentStarted(manager: FragmentManager, fragment: Fragment) {
        if (fragment is DialogFragment && coverable(fragment)) {
          hide(fragment)
        }
      }
    }

  /**
   * [covered] true: hides every DialogFragment shown in [activity], in its fragment manager and
   * every child fragment manager, and each one that starts until the cover opens. false: shows the
   * hidden ones again (those still added). The biometric prompt's own fragments (androidx.biometric)
   * are left: the lock asks through them. [covered] true also dismisses every open native menu
   * (Menus.dismissAll), which never comes back. Answers how many dialogs it hid or showed; 0 when
   * [activity] has no fragment manager of androidx's.
   */
  fun setCovered(activity: Activity?, covered: Boolean): Int {
    if (!covered) {
      return uncover()
    }
    val menus = Menus.dismissAll(activity)
    if (menus > 0) {
      Log.i(TAG, "dismissed $menus native menu(s) under the app lock")
    }
    return cover(activity)
  }

  private fun cover(activity: Activity?): Int {
    val fragmentActivity = activity as? FragmentActivity ?: return 0
    if (this.activity?.get() !== fragmentActivity) {
      uncover()
      fragmentActivity.supportFragmentManager.registerFragmentLifecycleCallbacks(starts, true)
      this.activity = WeakReference(fragmentActivity)
    }
    val shown = mutableListOf<DialogFragment>()
    collect(fragmentActivity.supportFragmentManager, shown)
    for (dialog in shown) {
      hide(dialog)
    }
    return shown.size
  }

  private fun uncover(): Int {
    activity?.get()?.supportFragmentManager?.unregisterFragmentLifecycleCallbacks(starts)
    activity = null
    val again = hidden.mapNotNull { it.get() }.filter { it.isAdded && it.dialog != null }
    hidden.clear()
    for (dialog in again) {
      dialog.dialog?.show()
    }
    return again.size
  }

  private fun hide(dialog: DialogFragment) {
    dialog.dialog?.hide() ?: return
    if (hidden.none { it.get() === dialog }) {
      hidden.add(WeakReference(dialog))
    }
  }

  private fun coverable(fragment: DialogFragment) = !fragment.javaClass.name.startsWith(BIOMETRIC)

  private fun collect(manager: FragmentManager, into: MutableList<DialogFragment>) {
    for (fragment in manager.fragments) {
      if (!fragment.isAdded) {
        continue
      }
      if (fragment is DialogFragment && coverable(fragment) && fragment.dialog != null) {
        into.add(fragment)
      }
      collect(fragment.childFragmentManager, into)
    }
  }

  /** Kept from R8 by consumer-rules.pro (ConsumerRulesTest). */
  internal const val BIOMETRIC = "androidx.biometric."
  private const val TAG = "SocioDevice"
}
