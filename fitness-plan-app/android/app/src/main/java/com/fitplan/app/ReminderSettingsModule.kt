package com.fitplan.app

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class ReminderSettingsModule(private val app: ReactApplicationContext) : ReactContextBaseJavaModule(app) {
    override fun getName() = "FitplanReminderSettings"

    @ReactMethod
    fun openExactAlarmSettings(promise: Promise) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            promise.resolve(null)
            return
        }
        app.runOnUiQueueThread {
            val action = Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM
            try {
                val intent = Intent(action, Uri.fromParts("package", app.packageName, null))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                try {
                    app.startActivity(intent)
                } catch (_: ActivityNotFoundException) {
                    app.startActivity(Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
                promise.resolve(null)
            } catch (error: Exception) {
                promise.reject("exact_alarm_settings", error)
            }
        }
    }
}
