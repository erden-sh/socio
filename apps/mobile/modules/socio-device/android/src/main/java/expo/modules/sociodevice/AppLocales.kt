package expo.modules.sociodevice

import android.app.LocaleManager
import android.content.Context
import android.content.res.Resources
import android.os.Build
import android.os.LocaleList
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.os.LocaleListCompat

// The app's per-app language (socio-147, README.md). Android 13 and later keep it in
// LocaleManager, which also shows it in Settings › Apps › Language; before 13, AppCompat holds it
// for the process only, so the app sets it again at every launch. What the app set itself is kept
// in its own preferences, so JavaScript can tell it from one the person picked in Android's Settings.
object AppLocales {
  private const val PREFERENCES = "socio-device"
  private const val APPLIED = "appLocales"

  fun read(context: Context?): Map<String, List<String>> {
    if (context == null) {
      return mapOf("system" to emptyList(), "app" to emptyList(), "applied" to emptyList())
    }
    return mapOf("system" to system(context), "app" to app(context), "applied" to applied(context))
  }

  fun set(context: Context?, tags: List<String>) {
    val joined = tags.joinToString(",")
    context
      ?.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
      ?.edit()
      ?.putString(APPLIED, joined)
      ?.apply()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      context?.getSystemService(LocaleManager::class.java)?.applicationLocales = LocaleList.forLanguageTags(joined)
    } else {
      AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags(joined))
    }
  }

  // The phone's own languages. Below 13 the system's configuration, which a per-app language
  // set through AppCompat doesn't touch (it overrides the activities' configuration only).
  private fun system(context: Context): List<String> =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      tags(context.getSystemService(LocaleManager::class.java)?.systemLocales?.toLanguageTags())
    } else {
      tags(Resources.getSystem().configuration.locales.toLanguageTags())
    }

  private fun app(context: Context): List<String> =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      tags(context.getSystemService(LocaleManager::class.java)?.applicationLocales?.toLanguageTags())
    } else {
      tags(AppCompatDelegate.getApplicationLocales().toLanguageTags())
    }

  private fun applied(context: Context): List<String> =
    tags(context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).getString(APPLIED, null))

  private fun tags(joined: String?): List<String> = joined?.split(",")?.filter { it.isNotEmpty() } ?: emptyList()
}
