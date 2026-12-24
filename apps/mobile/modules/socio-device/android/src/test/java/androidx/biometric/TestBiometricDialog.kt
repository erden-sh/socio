package androidx.biometric

import androidx.fragment.app.DialogFragment

// Stands in for androidx.biometric's own dialog fragment (FingerprintDialogFragment), which
// Dialogs.dismissAll leaves by its package (DialogsTest).
class TestBiometricDialog : DialogFragment()
