package uts.sdk.modules.yingkeUpdate

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL

/** A bounded transfer; the caller owns URL authorization and final APK/signature verification. */
internal object UpdateTransfer {
    class LinkExpired : IllegalStateException()
    fun download(
        url: URL, partial: File, expected: Long, deadline: Long,
        now: () -> Long, active: () -> Boolean,
        connected: (HttpURLConnection?) -> Unit,
        progress: (Int) -> Unit,
        pause: (Long) -> Unit = { Thread.sleep(it) }
    ) {
        require(expected in 100..67108864)
        if (partial.length() > expected) check(partial.delete())
        var attempts = 0
        var previousPercent = -1
        fun guard() {
            check(active())
            if (now() >= deadline) throw SocketTimeoutException()
        }
        while (partial.length() < expected) {
            guard()
            var conn: HttpURLConnection? = null
            try {
                var offset = partial.length()
                conn = url.openConnection() as HttpURLConnection
                connected(conn)
                conn.instanceFollowRedirects = false
                conn.useCaches = false
                conn.connectTimeout = 15000
                conn.readTimeout = 30000
                conn.setRequestProperty("Accept-Encoding", "identity")
                if (offset > 0) conn.setRequestProperty("Range", "bytes=$offset-")
                guard()
                val status = conn.responseCode
                if (status == 403) throw LinkExpired()
                if (status in listOf(429, 500, 502, 503, 504)) throw IOException()
                require(status == 200 || status == 206)
                if (status == 200) offset = 0
                else require(conn.getHeaderField("Content-Range") == "bytes $offset-${expected - 1}/$expected")
                val advertised = conn.getHeaderField("Content-Length")?.toLongOrNull()
                require(advertised == null || advertised == expected - offset)
                conn.inputStream.use { input ->
                    FileOutputStream(partial, offset > 0).use { out ->
                        val bytes = ByteArray(65536)
                        var total = offset
                        while (true) {
                            guard()
                            val count = input.read(bytes)
                            if (count < 0) break
                            total += count
                            require(total <= expected)
                            out.write(bytes, 0, count)
                            val percent = (total * 100 / expected).toInt()
                            if (percent != previousPercent) { progress(percent); previousPercent = percent }
                        }
                        out.fd.sync()
                        if (total != expected) throw IOException()
                    }
                }
            } catch (error: IOException) {
                if (!active() || ++attempts >= 4 || now() >= deadline) throw error
                pause(1000L shl (attempts - 1))
            } finally { conn?.disconnect(); connected(null) }
        }
        guard()
    }
}
