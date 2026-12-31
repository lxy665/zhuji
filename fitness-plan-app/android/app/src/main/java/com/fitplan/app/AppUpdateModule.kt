package com.fitplan.app

import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.facebook.react.bridge.*
import java.io.File
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import javax.net.ssl.HttpsURLConnection

class UpdateProvider : FileProvider()

class AppUpdateModule(private val app: ReactApplicationContext) : ReactContextBaseJavaModule(app) {
    override fun getName() = "FitplanUpdate"
    private val worker = Executors.newSingleThreadExecutor()

    private fun progress(stage: String, done: Long = 0L, total: Long = 0L) {
        app.emitDeviceEvent("FitplanUpdateProgress", Arguments.createMap().apply {
            putString("stage", stage)
            putDouble("done", done.toDouble())
            putDouble("total", total.toDouble())
        })
    }

    private fun digest(file: File): String {
        progress("verify")
        val md = MessageDigest.getInstance("SHA-256")
        file.inputStream().buffered().use { input ->
            val buf = ByteArray(65536)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    @ReactMethod
    @Suppress("DEPRECATION")
    fun install(base: String, hash: String, promise: Promise) {
        worker.execute {
            try {
                require(hash.matches(Regex("[0-9a-f]{64}")))
                val dir = File(app.cacheDir, "updates").apply { mkdirs() }
                val file = File(dir, hash + ".apk")
                dir.listFiles()?.filter { it != file }?.forEach { it.delete() }
                if (!file.exists() || digest(file) != hash) {
                    progress("connect")
                    require(base.startsWith("https://"))
                    val url = URL(base + "/app/releases/" + hash + ".apk")
                    val conn = url.openConnection() as HttpsURLConnection
                    try {
                        conn.connectTimeout = 15000
                        conn.readTimeout = 45000
                        conn.instanceFollowRedirects = false
                        require(conn.responseCode == 200)
                        val total = conn.contentLengthLong
                        require(total in 1L..268435456L)
                        progress("download", 0, total)
                        conn.inputStream.use { input -> file.outputStream().use { out ->
                            val buf = ByteArray(65536)
                            var done = 0L
                            var last = 0L
                            while (true) {
                                val count = input.read(buf)
                                if (count < 0) break
                                done += count
                                require(done <= total)
                                out.write(buf, 0, count)
                                val now = android.os.SystemClock.elapsedRealtime()
                                if (now - last >= 120 || done == total) {
                                    progress("download", done, total)
                                    last = now
                                }
                            }
                            require(done == total)
                        } }
                        require(digest(file) == hash)
                    } finally { conn.disconnect() }
                }
                val pm = app.packageManager
                val own = pm.getPackageInfo(app.packageName, PackageManager.GET_SIGNATURES)
                val apk = requireNotNull(pm.getPackageArchiveInfo(file.path, PackageManager.GET_SIGNATURES))
                require(apk.packageName == app.packageName && apk.versionCode >= own.versionCode)
                require(!apk.signatures.isNullOrEmpty() && apk.signatures.contentEquals(own.signatures))
                val permission = Build.VERSION.SDK_INT >= 26 && !pm.canRequestPackageInstalls()
                progress(if (permission) "permission" else "install")
                val intent = if (permission) Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + app.packageName))
                else Intent(Intent.ACTION_VIEW).setDataAndType(
                    FileProvider.getUriForFile(app, app.packageName + ".updates", file),
                    "application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                app.runOnUiQueueThread {
                    try {
                        val activity = app.currentActivity ?: error("inactive")
                        activity.startActivity(intent)
                        promise.resolve(permission)
                    } catch (e: Exception) { promise.reject("open", e) }
                }
            } catch (e: Exception) { promise.reject("download", e) }
        }
    }
}
