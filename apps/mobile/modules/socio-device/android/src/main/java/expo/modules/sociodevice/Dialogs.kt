package expo.modules.sociodevice

import android.app.Activity
import androidx.fragment.app.DialogFragment
import androidx.fragment.app.FragmentActivity
import androidx.fragment.app.FragmentManager

// The app lock's cover on Android is a view over the activity's root (src/screens/cover-layer.tsx),
// and a DialogFragment draws in a window of its own, above the activity and so above the cover:
// React Native's Alert (DialogModule's AlertFragment) and the date picker
// (@react-native-community/datetimepicker's dialog fragments). As the cover closes, JavaScript
// dismisses them all (socio-179, src/platform/cover-dialogs.ts). A dismissal is a cancel: both
// libraries answer it as "dismissed", never as a button press, so no action runs.
object Dialogs {
  /**
   * Dismisses every DialogFragment shown in [activity], in its fragment manager and every child
   * fragment manager, allowing state loss (the activity may be stopping). The biometric prompt's
   * own fragments (androidx.biometric) are left: the lock asks through them. Answers how many went;
   * 0 when [activity] has no fragment manager of androidx's.
   */
  fun dismissAll(activity: Activity?): Int {
    val manager = (activity as? FragmentActivity)?.supportFragmentManager ?: return 0
    val shown = mutableListOf<DialogFragment>()
    collect(manager, shown)
    for (dialog in shown) {
      dialog.dismissAllowingStateLoss()
    }
    return shown.size
  }

  private fun collect(manager: FragmentManager, into: MutableList<DialogFragment>) {
    for (fragment in manager.fragments) {
      if (!fragment.isAdded) {
        continue
      }
      if (fragment is DialogFragment && !fragment.javaClass.name.startsWith(BIOMETRIC)) {
        // Its children go with it.
        into.add(fragment)
        continue
      }
      collect(fragment.childFragmentManager, into)
    }
  }

  private const val BIOMETRIC = "androidx.biometric."
}
