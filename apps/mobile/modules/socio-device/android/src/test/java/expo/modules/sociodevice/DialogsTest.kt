package expo.modules.sociodevice

import android.app.Activity
import android.content.DialogInterface
import android.os.Looper
import android.view.View
import androidx.biometric.TestBiometricDialog
import androidx.fragment.app.DialogFragment
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config

// Dialogs.setCovered under Robolectric (socio-179): while covered, the dialog fragments an activity
// shows (one of them in a child fragment manager) are hidden, and so is one that starts meanwhile
// (a new one, or one its activity starts again after a stop); once uncovered they show again. None
// is dismissed or canceled (React Native's Alert and the date picker answer those as a cancel),
// and the biometric prompt's stay as they are.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 34], manifest = Config.NONE)
class DialogsTest {
  class CountingDialog : DialogFragment() {
    var dismissals = 0
    var cancels = 0

    override fun onDismiss(dialog: DialogInterface) {
      super.onDismiss(dialog)
      dismissals += 1
    }

    override fun onCancel(dialog: DialogInterface) {
      super.onCancel(dialog)
      cancels += 1
    }
  }

  private lateinit var controller: ActivityController<FragmentActivity>

  private fun activity(): FragmentActivity {
    controller = Robolectric.buildActivity(FragmentActivity::class.java).setup()
    return controller.get()
  }

  private fun idle() = shadowOf(Looper.getMainLooper()).idle()

  private fun shown(dialog: DialogFragment) = dialog.dialog!!.window!!.decorView.visibility == View.VISIBLE

  private fun assertShown(vararg dialogs: DialogFragment) = dialogs.forEach { assertTrue("shown", shown(it)) }

  private fun assertHidden(vararg dialogs: DialogFragment) = dialogs.forEach { assertTrue("hidden", !shown(it)) }

  private fun assertKept(vararg dialogs: CountingDialog) =
    dialogs.forEach {
      assertTrue("still added", it.isAdded)
      assertEquals("dismissed", 0, it.dismissals)
      assertEquals("canceled", 0, it.cancels)
    }

  @After
  fun tearDown() {
    Dialogs.setCovered(null, false)
  }

  @Test
  fun hidesEveryDialogFragmentWhileCoveredAndShowsThemAfter() {
    val activity = activity()
    val first = CountingDialog()
    val second = CountingDialog()
    first.show(activity.supportFragmentManager, "first")
    second.show(activity.supportFragmentManager, "second")
    idle()
    assertShown(first, second)

    assertEquals(2, Dialogs.setCovered(activity, true))
    idle()
    assertHidden(first, second)
    assertKept(first, second)

    assertEquals(2, Dialogs.setCovered(activity, false))
    idle()
    assertShown(first, second)
    assertKept(first, second)
  }

  @Test
  fun hidesOneInAChildFragmentManager() {
    val activity = activity()
    val host = Fragment()
    activity.supportFragmentManager.beginTransaction().add(host, "host").commitNow()
    val child = CountingDialog()
    child.show(host.childFragmentManager, "child")
    idle()

    assertEquals(1, Dialogs.setCovered(activity, true))
    assertHidden(child)
    Dialogs.setCovered(activity, false)
    assertShown(child)
    assertKept(child)
  }

  @Test
  fun hidesOneThatStartsWhileCoveredThenShowsIt() {
    val activity = activity()
    assertEquals(0, Dialogs.setCovered(activity, true))
    val late = CountingDialog()
    late.show(activity.supportFragmentManager, "late")
    idle()
    assertHidden(late)

    assertEquals(1, Dialogs.setCovered(activity, false))
    idle()
    assertShown(late)
    assertKept(late)
  }

  @Test
  fun keepsOneHiddenWhenItsActivityStartsAgainWhileCovered() {
    val activity = activity()
    val alert = CountingDialog()
    alert.show(activity.supportFragmentManager, "alert")
    idle()
    Dialogs.setCovered(activity, true)

    // DialogFragment hides its dialog as the activity stops and shows it as it starts again.
    controller.pause().stop()
    controller.start().resume()
    idle()
    assertHidden(alert)

    Dialogs.setCovered(activity, false)
    assertShown(alert)
    assertKept(alert)
  }

  @Test
  fun leavesTheBiometricPrompt() {
    val activity = activity()
    val prompt = TestBiometricDialog()
    val alert = CountingDialog()
    prompt.show(activity.supportFragmentManager, "prompt")
    alert.show(activity.supportFragmentManager, "alert")
    idle()

    assertEquals(1, Dialogs.setCovered(activity, true))
    TestBiometricDialog().show(activity.supportFragmentManager, "prompt-again")
    idle()
    activity.supportFragmentManager.fragments.filterIsInstance<TestBiometricDialog>().forEach { assertShown(it) }
    assertHidden(alert)

    Dialogs.setCovered(activity, false)
    assertShown(prompt, alert)
  }

  @Test
  fun answersZeroWithoutAFragmentActivity() {
    assertEquals(0, Dialogs.setCovered(null, true))
    assertEquals(0, Dialogs.setCovered(Robolectric.buildActivity(Activity::class.java).setup().get(), true))
    assertEquals(0, Dialogs.setCovered(null, false))
  }
}
