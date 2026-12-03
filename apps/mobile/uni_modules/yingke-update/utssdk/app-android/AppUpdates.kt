package uts.sdk.modules.yingkeUpdate

import android.app.Activity
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

object AppUpdates {
    private val busy = AtomicBoolean(false)
    private val generation = AtomicInteger(0)
    @Volatile private var connection: HttpURLConnection? = null
    @Volatile private var downloadProgress = 0
    @JvmStatic fun progress(): Int = downloadProgress
    private val uuid = Regex("^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$")
    private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it.toInt() and 255) }
    private fun code(p: PackageInfo): Long = if (Build.VERSION.SDK_INT >= 28) p.longVersionCode else p.versionCode.toLong()
    private fun flags() = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
    private fun certificate(p: PackageInfo): String {
        val signatures = if (Build.VERSION.SDK_INT >= 28) p.signingInfo?.apkContentsSigners else p.signatures
        require(signatures != null && signatures.size == 1)
        return hex(MessageDigest.getInstance("SHA-256").digest(signatures[0].toByteArray()))
    }
    private fun verifyFile(activity: Activity, file: File, r: JSONObject) {
        require(file.length() == r.getLong("sizeBytes"))
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input -> val b=ByteArray(65536);while(true){val n=input.read(b);if(n<0)break;digest.update(b,0,n)} }
        require(hex(digest.digest()) == r.getString("sha256"))
        val pm=activity.packageManager
        val installed=pm.getPackageInfo(activity.packageName,flags())
        val archive=pm.getPackageArchiveInfo(file.absolutePath,flags()) ?: error("INVALID_APK")
        require(archive.packageName == activity.packageName && archive.packageName == r.getString("packageName"))
        require(code(archive) == r.getLong("versionCode") && code(archive)>code(installed))
        require(certificate(archive)==certificate(installed) && certificate(archive)==r.getString("certificateSha256"))
    }
    @JvmStatic fun call(activity: Activity, raw: String, callback: (String)->Unit) {
        fun send(value: JSONObject) { activity.runOnUiThread { callback(value.toString()) } }
        val r=try { JSONObject(raw) } catch(_:Exception){send(JSONObject().put("error","UPDATE_INVALID"));return}
        when(r.optString("operation")) {
            "info" -> try {
                val p=activity.packageManager.getPackageInfo(activity.packageName,flags())
                send(JSONObject().put("platform","android").put("packageName",activity.packageName).put("versionCode",code(p)).put("versionName",p.versionName).put("sdk",Build.VERSION.SDK_INT))
            }catch(_:Exception){send(JSONObject().put("error","UPDATE_UNAVAILABLE"))}
            "cancel" -> { generation.incrementAndGet();connection?.disconnect();send(JSONObject().put("cancelled",true)) }
            "download", "verify" -> {
                if (!busy.compareAndSet(false, true)) {
                    send(JSONObject().put("error", "UPDATE_BUSY"))
                    return
                }
                val current = generation.incrementAndGet()
                val downloading = r.optString("operation") == "download"
                if (downloading) downloadProgress = 0
                Thread {
                    var partial: File? = null
                    var failureCode = if (downloading) "UPDATE_DOWNLOAD_FAILED" else "UPDATE_VERIFY_FAILED"
                    val result = try {
                        val id = r.getString("releaseId")
                        require(uuid.matches(id))
                        val directory = File(activity.cacheDir, "yingke-updates").apply { mkdirs() }
                        val file = File(directory, "$id.apk")
                        val expectedBytes = r.getLong("sizeBytes")
                        require(expectedBytes in 100..67108864)
                        if (downloading) {
                            require(generation.get() == current)
                            directory.listFiles()?.filter { it.name != "$id.apk" }?.forEach { it.delete() }
                            val url = URL(r.getString("downloadUrl"))
                            require(url.protocol == "https" && url.userInfo == null && url.ref == null)
                            require(url.path.startsWith("/app-downloads/$id/"))
                            val conn = url.openConnection() as HttpURLConnection
                            connection = conn
                            conn.instanceFollowRedirects = false
                            conn.useCaches = false
                            conn.connectTimeout = 15000
                            conn.readTimeout = 20000
                            conn.setRequestProperty("Accept-Encoding", "identity")
                            require(generation.get() == current)
                            val status = conn.responseCode
                            if (status == 403) failureCode = "UPDATE_LINK_EXPIRED"
                            require(status == 200)
                            val advertised = conn.getHeaderField("Content-Length")?.toLongOrNull()
                            require(advertised == null || advertised == expectedBytes)
                            val destination = File(directory, "$id.part")
                            partial = destination
                            val deadline = SystemClock.elapsedRealtime() + 600000
                            conn.inputStream.use { input ->
                                destination.outputStream().use { out ->
                                    val bytes = ByteArray(65536)
                                    var total = 0L
                                    while (true) {
                                        require(generation.get() == current)
                                        if (SystemClock.elapsedRealtime() >= deadline) throw SocketTimeoutException()
                                        val count = input.read(bytes)
                                        if (count < 0) break
                                        total += count
                                        require(total <= expectedBytes)
                                        out.write(bytes, 0, count)
                                        downloadProgress = (total * 100 / expectedBytes).toInt()
                                    }
                                    require(total == expectedBytes)
                                }
                            }
                            failureCode = "UPDATE_VERIFY_FAILED"
                            verifyFile(activity, destination, r)
                            require(generation.get() == current)
                            if (file.exists()) require(file.delete())
                            require(destination.renameTo(file))
                        } else {
                            require(r.getString("path") == file.absolutePath && file.canonicalFile.parentFile == directory.canonicalFile)
                            verifyFile(activity, file, r)
                            require(generation.get() == current)
                        }
                        JSONObject().put("verified", true).put("path", file.absolutePath)
                    } catch (error: Exception) {
                        val code = when {
                            generation.get() != current -> "UPDATE_CANCELLED"
                            error is SocketTimeoutException -> "UPDATE_DOWNLOAD_TIMEOUT"
                            else -> failureCode
                        }
                        JSONObject().put("error", code)
                    } finally {
                        try {
                            partial?.delete()
                            connection?.disconnect()
                        } finally {
                            connection = null
                            busy.set(false)
                        }
                    }
                    send(result)
                }.start()
            }
            else -> send(JSONObject().put("error","UPDATE_INVALID"))
        }
    }
}
