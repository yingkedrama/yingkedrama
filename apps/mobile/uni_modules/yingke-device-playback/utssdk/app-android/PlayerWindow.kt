package uts.sdk.modules.yingkeDevicePlayback

import android.app.Activity
import android.media.AudioAttributes
import android.media.AudioManager
import android.os.Build
import android.view.Window
import android.view.WindowManager
import java.lang.ref.WeakReference

object PlayerWindow {
    private const val secure = WindowManager.LayoutParams.FLAG_SECURE
    private var window = WeakReference<Window>(null)
    private var owner: String? = null
    private var addedFlag = false
    private var previousAudioPolicy: Int? = null

    // Page transitions can deliver the previous player's unload after the next show.
    @JvmStatic fun setProtected(activity: Activity, key: String, enabled: Boolean) {
        activity.runOnUiThread {
            val audio = activity.getSystemService(AudioManager::class.java)
            if (enabled) {
                val current = activity.window
                if (window.get() !== current) {
                    if (addedFlag) window.get()?.clearFlags(secure)
                    window = WeakReference(current)
                    addedFlag = current.attributes.flags and secure == 0
                }
                owner = key
                current.addFlags(secure)
                if (Build.VERSION.SDK_INT >= 29 && audio != null && previousAudioPolicy == null) {
                    previousAudioPolicy = audio.allowedCapturePolicy
                    audio.setAllowedCapturePolicy(AudioAttributes.ALLOW_CAPTURE_BY_NONE)
                }
            } else if (owner == key) {
                if (addedFlag) window.get()?.clearFlags(secure)
                window.clear()
                owner = null
                addedFlag = false
                if (Build.VERSION.SDK_INT >= 29) {
                    previousAudioPolicy?.let { audio?.setAllowedCapturePolicy(it) }
                    previousAudioPolicy = null
                }
            }
        }
    }
}
