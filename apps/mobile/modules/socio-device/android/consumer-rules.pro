# Kept names for socio-device's lookups by name (the app's release build runs R8, which renames
# classes and fields). Each class name or package the Kotlin code compares or reflects on is kept
# here; ConsumerRulesTest fails on one that isn't.

# Dialogs.kt leaves the biometric prompt's own dialog fragments by their package
# (FingerprintDialogFragment, the only DialogFragment in androidx.biometric 1.2.0-alpha04).
-keepnames class androidx.biometric.** extends androidx.fragment.app.DialogFragment
-keepnames class androidx.biometric.FingerprintDialogFragment

# Menus.kt finds @react-native-menu/menu's MenuView by its class name and reads two private fields.
-keepnames class com.reactnativemenu.MenuView
-keepclassmembers class com.reactnativemenu.MenuView {
  private android.widget.PopupMenu mPopupMenu;
  private boolean mIsMenuDisplayed;
}
