package uts.sdk.modules.yingkeDevicePlayback

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection
import kotlin.concurrent.thread

object DevicePlayback {
    private val random = SecureRandom()
    private val versions = Regex("[a-f0-9-]{36}")
    private val fileName = Regex("(?:index|480p|master(?:-low)?)\\.m3u8|key|seg[0-9]{5}\\.ts")
    private var current: MediaSession? = null
    private fun byteHash(value: String) = MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
    private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }
    private fun b64(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP or Base64.NO_PADDING or Base64.URL_SAFE)
    private fun nonce() = hex(ByteArray(16).also { random.nextBytes(it) })
    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private fun alias(account: String): String {
        require(account.matches(versions))
        return "hulahoop-device-v1-" + account
    }

    private fun enroll(account: String, challenge: String): JSONObject {
        require(Build.VERSION.SDK_INT >= 24 && challenge.matches(Regex("[a-f0-9]{64}")))
        val name = alias(account)
        val keys = store()
        if (keys.containsAlias(name)) keys.deleteEntry(name)
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").apply {
            initialize(KeyGenParameterSpec.Builder(name, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .setAttestationChallenge(byteHash(challenge))
                .build())
            generateKeyPair()
        }
        val chain = JSONArray()
        (store().getCertificateChain(name) ?: error("Attestation unavailable")).forEach {
            chain.put(Base64.encodeToString(it.encoded, Base64.NO_WRAP))
        }
        return JSONObject().put("platform", "android").put("chain", chain)
    }

    private fun sign(account: String, payload: String): ByteArray {
        val key = store().getKey(alias(account), null) as? java.security.PrivateKey
            ?: error("Device key unavailable")
        return Signature.getInstance("SHA256withECDSA").run {
            initSign(key)
            update(payload.toByteArray(Charsets.UTF_8))
            sign()
        }
    }

    private fun rawSignature(der: ByteArray): ByteArray {
        var next = 2
        val raw = ByteArray(64)
        require(der.size in 8..72 && der[0].toInt() == 48 && der[1].toInt() == der.size - 2)
        for (part in 0..1) {
            require(der[next++].toInt() == 2)
            val length = der[next++].toInt()
            require(length in 1..33 && next + length <= der.size)
            val skip = if (length == 33) 1 else 0
            val bytes = length - skip
            der.copyInto(raw, (part + 1) * 32 - bytes, next + skip, next + length)
            next += length
        }
        require(next == der.size)
        return raw
    }

    @Synchronized
    fun handle(context: Context, input: String): String {
        return try {
            val request = JSONObject(input)
            val operation = request.getString("operation")
            val result = when (operation) {
                "openStore" -> {
                    val url = request.getString("url")
                    require(url.matches(Regex("https://play\\.google\\.com/store/apps/details\\?id=[A-Za-z0-9_.]+")))
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    JSONObject()
                }
                "attest" -> enroll(request.getString("account"), request.getString("challenge"))
                "proof" -> JSONObject().put("assertion", b64(sign(request.getString("account"), request.getString("payload"))))
                "play" -> {
                    val session = MediaSession(context, request)
                    current?.close()
                    current = session
                    JSONObject().put("url", session.url)
                }
                "renew" -> {
                    current?.takeIf { it.id == request.getString("id") }
                        ?.renew(request.getString("lease"), request.getLong("expires")) ?: error("Ended session")
                    JSONObject()
                }
                "peerState" -> {
                    current?.takeIf { it.id == request.getString("id") }?.peerState(
                        request.getBoolean("upload"), request.getBoolean("buffer"), request.getLong("position"))
                    JSONObject()
                }
                "peerToken" -> {
                    current?.takeIf { it.id == request.getString("id") }?.peerToken(request.getString("token"))
                    JSONObject()
                }
                "stop" -> {
                    if (current?.id == request.getString("id")) {
                        current?.close()
                        current = null
                    }
                    JSONObject()
                }
                "stopAll" -> {
                    current?.close()
                    current = null
                    JSONObject()
                }
                else -> error("Unsupported request")
            }
            result.toString()
        } catch (_: Exception) {
            """{"error":"DEVICE_UNSUPPORTED"}"""
        }
    }

    private class MediaSession(context: Context, request: JSONObject) {
        val id: String = request.getString("id")
        private val account = request.getString("account")
        private val strict = request.optBoolean("strict")
        private val peers = if (strict && request.optBoolean("peer") && request.optString("device").matches(versions))
            runCatching {
                MediaPeers(context, id, request.getString("device"), request.optString("token")) { challenge, contextText ->
                    b64(sign(account, listOf("yk-device-v1", "p2p", challenge, contextText).joinToString("\n")))
                }
            }.getOrNull()
            else null
        private val timeline = mutableMapOf<String, Pair<Long, Long>>()
        private val delivered = mutableSetOf<String>()
        @Volatile private var position = 0L
        private val origin = URL(request.getString("url"))
        private val prefix = origin.path.substringBeforeLast('/') + "/"
        private val secret = "/" + nonce() + "/"
        private val root = File(context.cacheDir, "hulahoop-encrypted-media").also { it.mkdirs() }
        private val directory: File
        @Volatile private var lease = Lease(request.getString("lease"), request.getLong("expires"))
        private val server: ServerSocket
        private val workers = ThreadPoolExecutor(2, 4, 10, TimeUnit.SECONDS, ArrayBlockingQueue(8))
        val url: String

        init {
            require(origin.protocol == "https" && origin.host == "media.hulaquan.tv" &&
                origin.port == -1 && origin.query == null && origin.userInfo == null && origin.ref == null)
            val version = prefix.removePrefix("/media/v2/").removeSuffix("/")
            require(version.matches(versions) && origin.path == "/media/v2/$version/index.m3u8")
            directory = File(root, version).also { it.mkdirs() }
            server = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
            url = "http://127.0.0.1:${server.localPort}${secret}index.m3u8"
            thread(isDaemon = true, name = "hulahoop-media") {
                while (!server.isClosed) {
                    val client = try { server.accept() } catch (_: Exception) { break }
                    try { workers.execute { client.use { serve(it) } } }
                    catch (_: Exception) { client.close() }
                }
            }
        }

        fun renew(token: String, expires: Long) { lease = Lease(token, expires) }
        fun peerState(upload: Boolean, buffer: Boolean, position: Long) {
            if (kotlin.math.abs(this.position - position) > 2500L || !buffer)
                synchronized(timeline) { delivered.clear() }
            this.position = position
            peers?.state(upload, buffer)
        }
        fun peerToken(token: String) { peers?.token = token }
        fun close() { peers?.close(); server.close(); workers.shutdown() }

        private fun indexTimeline(bytes: ByteArray) = synchronized(timeline) {
            var start = 0L
            var duration = 0L
            bytes.toString(Charsets.UTF_8).lineSequence().forEach { line ->
                if (line.startsWith("#EXTINF:")) {
                    duration = ((line.substringAfter(':').substringBefore(',').toDoubleOrNull() ?: 0.0) * 1000).toLong()
                } else if (line.startsWith("seg") && line.matches(fileName) && duration in 1..15000) {
                    timeline[line] = Pair(start, start + duration)
                    start += duration
                    duration = 0L
                }
            }
        }
        private fun buffered(file: String): Boolean = synchronized(timeline) {
            val frames = timeline[file] ?: return@synchronized false
            val first = file.substring(3, 8).toInt()
            var end = frames.first
            for (index in first-1 downTo maxOf(if (first >= 10000) 10000 else 0, first-18)) {
                val name = "seg" + index.toString().padStart(5, '0') + ".ts"
                val previous = timeline[name] ?: return@synchronized false
                if (name !in delivered || previous.second != end) return@synchronized false
                if (previous.first <= position) return@synchronized frames.first - position >= 12000
                end = previous.first
            }
            false
        }

        private fun serve(socket: Socket) {
            try {
                socket.soTimeout = 4000
                val input = socket.getInputStream().buffered()
                val request = line(input)?.split(' ') ?: return
                if (request.size != 3 || request[0] !in listOf("GET", "HEAD") || !request[1].startsWith(secret)) return
                val file = request[1].removePrefix(secret)
                if (!file.matches(fileName)) return
                var range: String? = null
                var finished = false
                for (index in 0..31) {
                    val header = line(input) ?: return
                    if (header.isEmpty()) { finished = true; break }
                    if (header.startsWith("range:", ignoreCase = true)) range = header.substringAfter(':').trim()
                }
                if (!finished || server.isClosed) return
                val auth = lease
                if (auth.expires <= System.currentTimeMillis()) { reply(socket, 403); return }
                val full = request[0] == "GET" && (range == null || range == "bytes=0-")
                val bytes = read(file, auth.token, full)
                if (server.isClosed || lease.expires <= System.currentTimeMillis()) { reply(socket, 403); return }
                val mime = when (file) {
                    "index.m3u8", "480p.m3u8", "master.m3u8", "master-low.m3u8" -> "application/vnd.apple.mpegurl"
                    "key" -> "application/octet-stream"
                    else -> "video/mp2t"
                }
                send(socket, bytes, mime, range, request[0] == "HEAD")
                if (full && file.startsWith("seg"))
                    synchronized(timeline) { if (timeline.containsKey(file)) delivered.add(file) }
                if (file == "key") bytes.fill(0)
            } catch (_: PeerDenied) {
                runCatching { reply(socket, 403) }
            } catch (_: Exception) {
                runCatching { reply(socket, 503) }
            }
        }

        private fun read(file: String, token: String, peerEligible: Boolean): ByteArray {
            val stored = File(directory, file)
            val encrypted = file.startsWith("seg")
            if (encrypted && !strict && stored.isFile && stored.length() in 1..8_388_608) {
                stored.setLastModified(System.currentTimeMillis())
                return stored.readBytes()
            }
            if (encrypted && peerEligible) peers?.download(file, buffered(file))?.let { return it }
            val time = (System.currentTimeMillis() / 1000).toString()
            val random = nonce()
            val path = prefix + file
            val proof = listOf("yk-media-proof-v1", "GET", path, time, random, hex(byteHash(token))).joinToString("\n")
            val connection = URL("https://media.hulaquan.tv" + path).openConnection() as HttpsURLConnection
            try {
                connection.instanceFollowRedirects = false
                connection.connectTimeout = 5000
                connection.readTimeout = 7000
                connection.setRequestProperty("X-Media-Lease", token)
                connection.setRequestProperty("X-Media-Time", time)
                connection.setRequestProperty("X-Media-Nonce", random)
                connection.setRequestProperty("X-Media-Proof", b64(rawSignature(sign(account, proof))))
                val status = connection.responseCode
                if (status == 401 || status == 403) throw PeerDenied()
                require(status == 200)
                val limit = when { file == "key" -> 16; file.endsWith(".m3u8") -> 262_144; else -> 8_388_608 }
                return connection.inputStream.use { stream ->
                    val output = java.io.ByteArrayOutputStream()
                    val buffer = ByteArray(16_384)
                    while (true) {
                        val count = stream.read(buffer)
                        if (count == -1) break
                        require(output.size() + count <= limit)
                        output.write(buffer, 0, count)
                    }
                    output.toByteArray().also { bytes ->
                        require(bytes.isNotEmpty() && (file != "key" || bytes.size == 16))
                        if (file == "index.m3u8" || file == "480p.m3u8") indexTimeline(bytes)
                        if (encrypted) peers?.remember(file, bytes)
                        if (encrypted && !strict && !server.isClosed) runCatching {
                            synchronized(DevicePlayback) {
                                val temporary = File.createTempFile("segment-", ".tmp", directory)
                                try {
                                    temporary.writeBytes(bytes)
                                    temporary.renameTo(stored)
                                } finally { temporary.delete() }
                                trim(root)
                            }
                        }
                    }
                }
            } finally { connection.disconnect() }
        }
    }

    private data class Lease(val token: String, val expires: Long)
    private fun trim(root: File) {
        val files = root.walkTopDown().filter { it.isFile }.sortedBy { it.lastModified() }.toList()
        var bytes = files.sumOf { it.length() }
        var count = files.size
        for (file in files) {
            if (bytes <= 128L * 1024 * 1024 && count <= 1024) break
            val size = file.length()
            if (file.delete()) { bytes -= size; count -= 1 }
        }
        root.listFiles()?.forEach { if (it.isDirectory && it.list().isNullOrEmpty()) it.delete() }
    }

    private fun line(input: InputStream): String? {
        val result = StringBuilder()
        while (result.length < 1024) {
            val char = input.read()
            if (char == -1) return null
            if (char == 10) return result.toString().removeSuffix("\r")
            result.append(char.toChar())
        }
        return null
    }

    private fun reply(socket: Socket, status: Int) {
        socket.getOutputStream().write("HTTP/1.1 $status Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
    }

    private fun send(socket: Socket, data: ByteArray, mime: String, range: String?, head: Boolean) {
        val selected = range?.let { Regex("^bytes=(\\d+)-(\\d*)$").matchEntire(it) }
        if (range != null && selected == null) { reply(socket, 416); return }
        val start = selected?.groupValues?.get(1)?.toIntOrNull() ?: if (selected == null) 0 else -1
        val end = selected?.groupValues?.get(2)?.let { if (it.isEmpty()) data.lastIndex else it.toIntOrNull() ?: -1 } ?: data.lastIndex
        if (start !in data.indices || end < start) { reply(socket, 416); return }
        val last = minOf(end, data.lastIndex)
        val length = last - start + 1
        val status = if (selected == null) "200 OK" else "206 Partial Content"
        val contentRange = if (selected == null) "" else "Content-Range: bytes $start-$last/${data.size}\r\n"
        val output = socket.getOutputStream()
        output.write("HTTP/1.1 $status\r\nContent-Type: $mime\r\nContent-Length: $length\r\n${contentRange}Cache-Control: no-store\r\nConnection: close\r\n\r\n".toByteArray())
        if (!head) output.write(data, start, length)
    }
}
