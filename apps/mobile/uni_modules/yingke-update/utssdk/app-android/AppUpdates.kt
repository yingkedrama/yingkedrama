package uts.sdk.modules.yingkeUpdate

import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class UpdateFileProvider : FileProvider()

object AppUpdates {
    private val busy = AtomicBoolean(false)
    private val generation = AtomicInteger(0)
    @Volatile private var connection: HttpURLConnection? = null
    @Volatile private var context: Context? = null
    @Volatile private var deadline = 0L
    private const val maxDuration = 900000L
    private val uuid = Regex("^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$")
    private val hash = Regex("^[a-f0-9]{64}$")
    private val metadataFields = listOf("releaseId", "packageName", "versionCode", "sizeBytes", "sha256", "certificateSha256")
    private fun prefs(c: Context) = c.getSharedPreferences("yingke-update-state", Context.MODE_PRIVATE)
    private fun directory(c: Context) = File(c.filesDir, "yingke-updates").apply { check(mkdirs() || isDirectory) }
    private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it.toInt() and 255) }
    private fun code(p: PackageInfo): Long = if (Build.VERSION.SDK_INT >= 28) p.longVersionCode else p.versionCode.toLong()
    private fun flags() = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
    private fun certificate(p: PackageInfo): String {
        val signatures = if (Build.VERSION.SDK_INT >= 28) p.signingInfo?.apkContentsSigners else p.signatures
        require(signatures != null && signatures.size == 1)
        return hex(MessageDigest.getInstance("SHA-256").digest(signatures[0].toByteArray()))
    }
    private fun metadata(r: JSONObject) = JSONObject().apply { metadataFields.forEach { put(it, r.get(it)) } }
    private fun same(a: JSONObject, b: JSONObject) = metadataFields.all { a.optString(it) == b.optString(it) }
    private fun saved(c: Context): JSONObject = try { JSONObject(prefs(c).getString("state", "{}") ?: "{}") } catch (_: Exception) { JSONObject() }
    private fun save(c: Context, state: JSONObject) { prefs(c).edit().putString("state", state.toString()).commit() }
    private fun state(c: Context, phase: String, progress: Int, r: JSONObject, error: String? = null) {
        val value = metadata(r).put("phase", phase).put("progress", progress)
        if (error != null) value.put("error", error)
        if (phase == "downloaded") value.put("path", File(directory(c), r.getString("releaseId") + ".apk").absolutePath).put("verified", true)
        save(c, value)
    }
    private fun validate(c: Context, r: JSONObject) {
        require(uuid.matches(r.getString("releaseId")))
        require(r.getLong("sizeBytes") in 100..67108864)
        require(hash.matches(r.getString("sha256")) && hash.matches(r.getString("certificateSha256")))
        val installed = c.packageManager.getPackageInfo(c.packageName, flags())
        require(r.getString("packageName") == c.packageName && r.getLong("versionCode") > code(installed))
        require(r.getString("certificateSha256") == certificate(installed))
    }
    private fun verifyFile(c: Context, file: File, r: JSONObject) {
        validate(c, r)
        require(file.length() == r.getLong("sizeBytes"))
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input -> val b=ByteArray(65536);while(true){val n=input.read(b);if(n<0)break;digest.update(b,0,n)} }
        require(hex(digest.digest()) == r.getString("sha256"))
        val archive = c.packageManager.getPackageArchiveInfo(file.absolutePath, flags()) ?: error("INVALID_APK")
        require(archive.packageName == c.packageName && code(archive) == r.getLong("versionCode"))
        require(certificate(archive) == r.getString("certificateSha256"))
    }
    private fun verifiedPath(c: Context, r: JSONObject): File {
        validate(c, r)
        val file = File(directory(c), r.getString("releaseId") + ".apk")
        require(r.getString("path") == file.absolutePath && file.canonicalFile.parentFile == directory(c).canonicalFile)
        verifyFile(c, file, r)
        return file
    }
    private fun canInstall(c: Context) = Build.VERSION.SDK_INT < 26 || c.packageManager.canRequestPackageInstalls()
    @JvmStatic fun snapshot(): String {
        val c = context ?: return "{}"
        var value = saved(c)
        if (value.optString("phase") in listOf("downloading", "verifying")) {
            if (!busy.get()) {
                state(c, "error", value.optInt("progress"), value, "UPDATE_INTERRUPTED")
                value = saved(c)
            } else if (SystemClock.elapsedRealtime() > deadline) {
                interrupt("UPDATE_DOWNLOAD_TIMEOUT")
                value = saved(c)
            }
        }
        return value.toString()
    }
    @JvmStatic fun progress(): Int = try { JSONObject(snapshot()).optInt("progress") } catch (_: Exception) { 0 }
    fun interrupt(error: String) {
        generation.incrementAndGet()
        connection?.disconnect()
        val c = context ?: return
        val previous = saved(c)
        if (previous.has("releaseId") && previous.optString("phase") in listOf("downloading", "verifying"))
            state(c, "error", previous.optInt("progress"), previous, error)
    }
    fun startupFailed() { interrupt("UPDATE_BACKGROUND_UNAVAILABLE"); busy.set(false) }
    @JvmStatic fun call(activity: Activity, raw: String, callback: (String)->Unit) {
        val c = activity.applicationContext
        context = c
        fun send(value: JSONObject) { activity.runOnUiThread { callback(value.toString()) } }
        val r = try { JSONObject(raw) } catch (_: Exception) { send(JSONObject().put("error", "UPDATE_INVALID")); return }
        when(r.optString("operation")) {
            "info" -> try {
                val p = c.packageManager.getPackageInfo(c.packageName, flags())
                send(JSONObject().put("platform", "android").put("packageName", c.packageName).put("versionCode", code(p)).put("versionName", p.versionName).put("sdk", Build.VERSION.SDK_INT))
            } catch (_: Exception) { send(JSONObject().put("error", "UPDATE_UNAVAILABLE")) }
            "permission" -> send(JSONObject().put("allowed", canInstall(c)))
            "permission-settings" -> try {
                if (Build.VERSION.SDK_INT >= 26 && !canInstall(c))
                    activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + c.packageName)))
                send(JSONObject().put("opened", true))
            } catch (_: Exception) { send(JSONObject().put("error", "UPDATE_INSTALL_SETTINGS")) }
            "cancel" -> { interrupt("UPDATE_CANCELLED"); c.stopService(Intent(c, UpdateDownloadService::class.java)); send(JSONObject().put("cancelled", true)) }
            "download" -> try {
                validate(c, r)
                val old = saved(c)
                if (same(old, r) && ((busy.get() && old.optString("phase") in listOf("downloading", "verifying")) ||
                    (old.optString("phase") == "downloaded" && File(directory(c), r.getString("releaseId") + ".apk").isFile))) {
                    send(JSONObject().put("started", true))
                    return
                }
                val url = URL(r.getString("downloadUrl"))
                require(url.protocol == "https" && url.userInfo == null && url.ref == null && url.port in listOf(-1, 443))
                require(Regex("^/app-downloads/" + r.getString("releaseId") + "/[0-9]{10}/[a-f0-9]{64}$").matches(url.path) && url.query == null)
                if (!busy.compareAndSet(false, true)) { send(JSONObject().put("error", "UPDATE_BUSY")); return }
                generation.incrementAndGet()
                deadline = SystemClock.elapsedRealtime() + maxDuration
                try {
                    if (!same(old, r)) directory(c).listFiles()?.forEach { it.delete() }
                    state(c, "downloading", 0, r)
                    if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
                        try { activity.requestPermissions(arrayOf("android.permission.POST_NOTIFICATIONS"), 30110) } catch (_: Exception) { /* Denying notifications must not block the foreground download. */ }
                    }
                    val intent = Intent(c, UpdateDownloadService::class.java).putExtra("request", r.toString())
                    if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(intent) else c.startService(intent)
                    send(JSONObject().put("started", true))
                } catch (_: Exception) {
                    busy.set(false)
                    state(c, "error", 0, r, "UPDATE_BACKGROUND_UNAVAILABLE")
                    send(JSONObject().put("error", "UPDATE_BACKGROUND_UNAVAILABLE"))
                }
            } catch (_: Exception) { send(JSONObject().put("error", "UPDATE_INVALID")) }
            "verify", "install" -> Thread {
                val file = try { verifiedPath(c, r) } catch (_: Exception) { send(JSONObject().put("error", "UPDATE_VERIFY_FAILED")); return@Thread }
                if (r.optString("operation") == "verify") { send(JSONObject().put("verified", true).put("path", file.absolutePath)); return@Thread }
                activity.runOnUiThread {
                    if (!canInstall(c)) { send(JSONObject().put("error", "UPDATE_INSTALL_PERMISSION")); return@runOnUiThread }
                    try {
                        val uri = FileProvider.getUriForFile(c, c.packageName + ".updates.files", file)
                        val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        intent.clipData = ClipData.newRawUri("APK update", uri)
                        activity.startActivity(intent)
                        send(JSONObject().put("installerOpened", true))
                    } catch (_: Exception) { send(JSONObject().put("error", "UPDATE_INSTALL_FAILED")) }
                }
            }.start()
            else -> send(JSONObject().put("error", "UPDATE_INVALID"))
        }
    }
    fun runDownload(service: UpdateDownloadService, raw: String) {
        val c = service.applicationContext
        val current = generation.get()
        var r: JSONObject? = null
        var stage = "UPDATE_DOWNLOAD_FAILED"
        try {
            r = JSONObject(raw)
            validate(c, r)
            val id = r.getString("releaseId")
            val partial = File(directory(c), "$id.part")
            val file = File(directory(c), "$id.apk")
            val expected = r.getLong("sizeBytes")
            UpdateTransfer.download(
                URL(r.getString("downloadUrl")), partial, expected, deadline,
                { SystemClock.elapsedRealtime() }, { generation.get() == current },
                { connection = it },
                { percent -> state(c, "downloading", percent, r); service.showProgress(percent) }
            )
            require(generation.get() == current)
            stage = "UPDATE_VERIFY_FAILED"
            state(c, "verifying", 100, r)
            try { verifyFile(c, partial, r) } catch (e: Exception) { partial.delete(); throw e }
            require(generation.get() == current)
            if (file.exists()) require(file.delete())
            require(partial.renameTo(file))
            state(c, "downloaded", 100, r)
        } catch (error: Exception) {
            if (r != null && r.has("releaseId")) {
                val code = when {
                    generation.get() != current -> saved(c).optString("error", "UPDATE_CANCELLED")
                    error is UpdateTransfer.LinkExpired -> "UPDATE_LINK_EXPIRED"
                    error is SocketTimeoutException -> "UPDATE_DOWNLOAD_TIMEOUT"
                    else -> stage
                }
                state(c, "error", saved(c).optInt("progress"), r, code)
            }
        } finally {
            connection?.disconnect()
            connection = null
            busy.set(false)
            service.finishDownload()
        }
    }
}
