package expo.modules.sociodevice

import android.app.Activity
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.widget.PopupMenu
import java.lang.reflect.Field

// The native menus (@react-native-menu/menu's MenuView, src/screens/action-menu.tsx) open a
// PopupMenu, a PopupWindow of its own above the activity and so above the app lock's cover
// (socio-181). As the cover closes they are dismissed, not hidden: a menu holds nothing typed, it
// is one tap to open again, and a dismissed menu runs no item (PopupMenu.dismiss() calls only its
// OnDismissListener, MenuView's onClose; an item runs only from its own click). The library offers
// no way to close a menu from outside (no command, no ref method but `show`), and MenuView keeps
// its PopupMenu in a private field, so this finds each MenuView in the activity's views and reads
// the field by name. A library that renames it is caught by MenusTest, which reads the library's
// source; R8 keeps the names in the app's release build (consumer-rules.pro); at run time a missing
// field is logged and that menu is left open. None opens while
// covered: the screens under the cover take no touch (ReactViewGroup with pointerEvents 'none'
// intercepts and refuses every touch), and screen readers can't reach them.
internal object Menus {
  private const val TAG = "SocioDevice"
  // Kept from R8, the class name and both fields, by consumer-rules.pro (ConsumerRulesTest).
  internal const val MENU_VIEW = "com.reactnativemenu.MenuView"
  internal const val POPUP_FIELD = "mPopupMenu"
  internal const val DISPLAYED_FIELD = "mIsMenuDisplayed"

  private var fields: Pair<Field, Field?>? = null

  /** Dismisses every open MenuView menu in [activity]'s views; answers how many were open. */
  fun dismissAll(activity: Activity?): Int {
    val root = activity?.window?.peekDecorView() ?: return 0
    val menus = mutableListOf<View>()
    collect(root, menus)
    return menus.count { dismiss(it) }
  }

  private fun collect(view: View, into: MutableList<View>) {
    if (view.javaClass.name == MENU_VIEW) {
      into.add(view)
    }
    if (view is ViewGroup) {
      for (index in 0 until view.childCount) {
        collect(view.getChildAt(index), into)
      }
    }
  }

  private fun dismiss(menu: View): Boolean =
    try {
      val (popupField, displayedField) = fields ?: lookUp(menu.javaClass).also { fields = it }
      val popup = popupField.get(menu) as? PopupMenu
      val open = displayedField?.getBoolean(menu) ?: true
      if (popup != null && open) {
        popup.dismiss()
      }
      popup != null && open
    } catch (error: ReflectiveOperationException) {
      Log.w(TAG, "a native menu was not dismissed under the app lock", error)
      false
    }

  /** MenuView's `mPopupMenu`, and its `mIsMenuDisplayed` (without it, every menu counts as open). */
  private fun lookUp(type: Class<*>): Pair<Field, Field?> {
    val popup = type.getDeclaredField(POPUP_FIELD).apply { isAccessible = true }
    val displayed =
      try {
        type.getDeclaredField(DISPLAYED_FIELD).apply { isAccessible = true }
      } catch (_: NoSuchFieldException) {
        null
      }
    return popup to displayed
  }
}
