package expo.modules.sociodevice

import android.os.Looper
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.fragment.app.FragmentActivity
import com.reactnativemenu.MenuView
import java.io.File
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

// The native menus under the app lock (socio-181): Dialogs.setCovered(true) dismisses every open
// MenuView popup in the activity's views, nested ones too, fires no item, and leaves a closed one
// closed; the dialog fragments are still hidden and shown again as before (DialogsTest).
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 34], manifest = Config.NONE)
class MenusTest {
  private fun activity(): FragmentActivity = Robolectric.buildActivity(FragmentActivity::class.java).setup().get()

  private fun idle() = shadowOf(Looper.getMainLooper()).idle()

  private fun showing(menu: MenuView) = shadowOf(menu.popup).isShowing

  private fun menuIn(parent: ViewGroup): MenuView =
    MenuView(parent.context).also {
      parent.addView(it, ViewGroup.LayoutParams(200, 100))
    }

  @After
  fun tearDown() {
    Dialogs.setCovered(null, false)
  }

  @Test
  fun dismissesAnOpenMenuAndRunsNoItem() {
    val activity = activity()
    val root = FrameLayout(activity)
    activity.setContentView(root)
    val nested = LinearLayout(activity).also { root.addView(it) }
    val menu = menuIn(nested)
    idle()
    menu.show()
    idle()
    assertTrue("open", showing(menu))

    Dialogs.setCovered(activity, true)
    idle()
    assertFalse("dismissed", showing(menu))
    assertEquals("closed once", 1, menu.closes)
    assertEquals("no item ran", 0, menu.itemClicks)
    assertEquals("nothing more is open", 0, Menus.dismissAll(activity))

    Dialogs.setCovered(activity, false)
    idle()
    assertFalse("stays dismissed", showing(menu))
    assertEquals(0, menu.itemClicks)
  }

  @Test
  fun dismissesEveryOpenMenuAndCountsOnlyThose() {
    val activity = activity()
    val root = FrameLayout(activity)
    activity.setContentView(root)
    val open = menuIn(root)
    val closed = menuIn(root)
    idle()
    open.show()
    idle()

    assertEquals(1, Menus.dismissAll(activity))
    idle()
    assertFalse(showing(open))
    assertEquals(1, open.closes)
    assertEquals(0, closed.closes)
    assertEquals(0, open.itemClicks + closed.itemClicks)
  }

  @Test
  fun anItemStillRunsWhileUncovered() {
    // The stand-in's items are wired as the library's: a click runs one, which dismissal never does.
    val activity = activity()
    val root = FrameLayout(activity)
    activity.setContentView(root)
    val menu = menuIn(root)
    idle()
    menu.show()
    idle()
    menu.popup.menu.performIdentifierAction(1, 0)
    assertEquals(1, menu.itemClicks)
  }

  @Test
  fun keepsHidingDialogsWithAMenuOpen() {
    val activity = activity()
    val root = FrameLayout(activity)
    activity.setContentView(root)
    val menu = menuIn(root)
    val alert = DialogsTest.CountingDialog()
    alert.show(activity.supportFragmentManager, "alert")
    idle()
    menu.show()
    idle()

    assertEquals("counts the dialogs", 1, Dialogs.setCovered(activity, true))
    idle()
    assertFalse(showing(menu))
    assertFalse(alert.dialog!!.window!!.decorView.isShown)
    assertEquals(0, alert.dismissals)

    assertEquals(1, Dialogs.setCovered(activity, false))
    idle()
    assertTrue(alert.dialog!!.window!!.decorView.isShown)
  }

  @Test
  fun answersZeroWithoutAnActivity() {
    assertEquals(0, Menus.dismissAll(null))
  }

  @Test
  fun theLibraryStillHasTheFieldsMenusReads() {
    // Menus.kt reads MenuView's private fields by name; an upgrade that renames them must fail here.
    val source = librarySource()
    assertTrue("mPopupMenu", Regex("""private val mPopupMenu: PopupMenu\b""").containsMatchIn(source))
    assertTrue("mIsMenuDisplayed", Regex("""private var mIsMenuDisplayed\b""").containsMatchIn(source))
    assertTrue("class name", source.contains("package com.reactnativemenu") && source.contains("class MenuView("))
  }

  private fun librarySource(): String {
    val path = "node_modules/@react-native-menu/menu/android/src/main/java/com/reactnativemenu/MenuView.kt"
    var dir: File? = File(System.getProperty("user.dir")!!).absoluteFile
    while (dir != null) {
      val file = File(dir, path)
      if (file.isFile) {
        return file.readText()
      }
      dir = dir.parentFile
    }
    throw AssertionError("no $path above ${System.getProperty("user.dir")}")
  }
}
