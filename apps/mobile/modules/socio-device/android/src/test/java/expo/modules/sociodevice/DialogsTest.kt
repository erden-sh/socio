package expo.modules.sociodevice

import android.app.Activity
import android.content.DialogInterface
import android.os.Looper
import androidx.biometric.TestBiometricDialog
import androidx.fragment.app.DialogFragment
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

// Dialogs.dismissAll under Robolectric (socio-179): the dialog fragments an activity shows, one
// of them in a child fragment manager, go as a dismissal (the callback React Native's Alert and
// the date picker answer "dismissed" from), and the biometric prompt's stay.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 34], manifest = Config.NONE)
class DialogsTest {
  class CountingDialog : DialogFragment() {
    var dismissals = 0

    override fun onDismiss(dialog: DialogInterface) {
      super.onDismiss(dialog)
      dismissals += 1
    }
  }

  private fun activity(): FragmentActivity =
    Robolectric.buildActivity(FragmentActivity::class.java).setup().get()

  private fun idle() = shadowOf(Looper.getMainLooper()).idle()

  @Test
  fun dismissesEveryDialogFragmentShown() {
    val activity = activity()
    val first = CountingDialog()
    val second = CountingDialog()
    first.show(activity.supportFragmentManager, "first")
    second.show(activity.supportFragmentManager, "second")
    idle()
    assertTrue(first.dialog!!.isShowing)
    assertTrue(second.dialog!!.isShowing)

    assertEquals(2, Dialogs.dismissAll(activity))
    idle()

    for (dialog in listOf(first, second)) {
      assertFalse(dialog.isAdded)
      assertEquals(1, dialog.dismissals)
    }
    assertEquals(emptyList<Fragment>(), activity.supportFragmentManager.fragments)
  }

  @Test
  fun dismissesOneInAChildFragmentManager() {
    val activity = activity()
    val host = Fragment()
    activity.supportFragmentManager.beginTransaction().add(host, "host").commitNow()
    val child = CountingDialog()
    child.show(host.childFragmentManager, "child")
    idle()
    assertTrue(child.dialog!!.isShowing)

    assertEquals(1, Dialogs.dismissAll(activity))
    idle()

    assertFalse(child.isAdded)
    assertEquals(1, child.dismissals)
    assertTrue(host.isAdded)
  }

  @Test
  fun leavesTheBiometricPrompt() {
    val activity = activity()
    val prompt = TestBiometricDialog()
    val alert = CountingDialog()
    prompt.show(activity.supportFragmentManager, "prompt")
    alert.show(activity.supportFragmentManager, "alert")
    idle()

    assertEquals(1, Dialogs.dismissAll(activity))
    idle()

    assertTrue(prompt.isAdded)
    assertTrue(prompt.dialog!!.isShowing)
    assertFalse(alert.isAdded)
  }

  @Test
  fun answersZeroWithoutAFragmentActivity() {
    assertEquals(0, Dialogs.dismissAll(null))
    assertEquals(0, Dialogs.dismissAll(Robolectric.buildActivity(Activity::class.java).setup().get()))
    assertEquals(0, Dialogs.dismissAll(activity()))
  }
}
