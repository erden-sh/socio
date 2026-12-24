package com.reactnativemenu

import android.content.Context
import android.view.Menu
import android.widget.FrameLayout
import android.widget.PopupMenu

// Stands in for @react-native-menu/menu's MenuView (its android/.../MenuView.kt, which needs React
// Native to construct), with the same class name and the two private fields Menus.kt reads:
// `mPopupMenu`, a PopupMenu anchored to the view, and `mIsMenuDisplayed`, set as it shows and
// cleared by an item's click or the dismissal, as the library does. MenusTest checks the library's
// source still declares both.
class MenuView(context: Context) : FrameLayout(context) {
  private val mPopupMenu: PopupMenu = PopupMenu(context, this)
  private var mIsMenuDisplayed = false

  var itemClicks = 0
  var closes = 0

  val popup: PopupMenu
    get() = mPopupMenu

  fun show() {
    mPopupMenu.menu.clear()
    for (index in 0 until 3) {
      mPopupMenu.menu.add(Menu.NONE, index + 1, index, "Item $index").setOnMenuItemClickListener {
        mIsMenuDisplayed = false
        itemClicks += 1
        true
      }
    }
    mPopupMenu.setOnDismissListener {
      mIsMenuDisplayed = false
      closes += 1
    }
    mIsMenuDisplayed = true
    mPopupMenu.show()
  }
}
