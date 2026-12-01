package uts.sdk.modules.yingkeUpdate

import android.app.Activity
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

object AppUpdates {
    private val busy = AtomicBoolean(false)
    private val generation = AtomicInteger(0)
    @Volatile private var connection: HttpURLConnection? = null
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
            "download","verify" -> {
                if(!busy.compareAndSet(false,true)){send(JSONObject().put("error","UPDATE_BUSY"));return}
                val current=generation.incrementAndGet()
                Thread {
                    var partial:File?=null
                    try {
                        val id=r.getString("releaseId");require(uuid.matches(id))
                        val directory=File(activity.cacheDir,"yingke-updates").apply { mkdirs() }
                        val file=File(directory,"$id.apk")
                        require(r.getLong("sizeBytes") in 100..67108864)
                        if(r.getString("operation")=="download"){
                            directory.listFiles()?.filter{it.name!="$id.apk"}?.forEach{it.delete()}
                            val url=URL(r.getString("downloadUrl"));require(url.protocol=="https" && url.userInfo==null && url.ref==null)
                            require(url.path.startsWith("/app-downloads/$id/"))
                            val conn=url.openConnection() as HttpURLConnection;connection=conn
                            conn.instanceFollowRedirects=false;conn.useCaches=false;conn.connectTimeout=15000;conn.readTimeout=20000
                            conn.setRequestProperty("Accept-Encoding","identity")
                            require(conn.responseCode==200)
                            val expected=r.getLong("sizeBytes");val advertised=conn.getHeaderField("Content-Length")?.toLongOrNull()
                            require(advertised==null||advertised==expected)
                            partial=File(directory,"$id.part");val deadline=System.currentTimeMillis()+600000
                            conn.inputStream.use { input -> partial!!.outputStream().use { out ->
                                val bytes=ByteArray(65536);var total=0L;var last=-1
                                while(true){
                                    require(generation.get()==current && System.currentTimeMillis()<deadline)
                                    val n=input.read(bytes);if(n<0)break;total+=n;require(total<=expected);out.write(bytes,0,n)
                                    val progress=(total*100/expected).toInt();if(progress!=last){last=progress;send(JSONObject().put("progress",progress))}
                                }
                                require(total==expected)
                            } }
                            verifyFile(activity,partial!!,r);require(generation.get()==current)
                            if(file.exists())require(file.delete());require(partial!!.renameTo(file))
                        } else {
                            require(r.getString("path")==file.absolutePath && file.canonicalFile.parentFile==directory.canonicalFile)
                            verifyFile(activity,file,r);require(generation.get()==current)
                        }
                        send(JSONObject().put("verified",true).put("path",file.absolutePath))
                    }catch(_:Exception){send(JSONObject().put("error",if(generation.get()!=current)"UPDATE_CANCELLED" else "UPDATE_VERIFY_FAILED"))}
                    finally { partial?.delete();connection?.disconnect();connection=null;busy.set(false) }
                }.start()
            }
            else -> send(JSONObject().put("error","UPDATE_INVALID"))
        }
    }
}
