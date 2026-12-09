package uts.sdk.modules.yingkeDevicePlayback

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.util.Base64
import livekit.org.webrtc.*
import org.json.JSONObject
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.net.URL
import java.nio.ByteBuffer
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.PublicKey
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.FutureTask
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection

internal class PeerDenied : Exception()

internal class MediaPeers(
    private val context: Context,
    private val playback: String,
    private val device: String,
    token: String,
    private val proof: (String, String) -> String
) {
    private data class Digest(val bytes: Int, val hash: String)
    private data class Ticket(val from: String, val to: String, val segment: String, val bytes: Int, val hash: String, val until: Long)
    private class Incoming(val length: Int) {
        val done = CountDownLatch(1)
        val data = ByteArrayOutputStream()
        @Volatile var result: ByteArray? = null
    }
    private class Link(val id: String, val pc: PeerConnection) {
        @Volatile var channel: DataChannel? = null
        @Volatile var incoming: Incoming? = null
        @Volatile var upload: Boolean = true
        var sending = false
        val ice = ArrayList<IceCandidate>()
    }

    @Volatile var token = token
    @Volatile private var closed = false
    @Volatile private var active = false
    @Volatile private var permitted = false
    @Volatile private var room: JSONObject? = null
    @Volatile private var verifyKey: PublicKey? = null
    @Volatile private var quality: String? = null
    @Volatile private var revoked = false
    @Volatile private var unavailable = false
    @Volatile private var retryAfter = 0L
    @Volatile private var preferred: String? = null
    @Volatile private var stream: HttpsURLConnection? = null
    private val digests = ConcurrentHashMap<String, Digest>()
    private val links = ConcurrentHashMap<String, Link>()
    private val cache = LinkedHashMap<String, ByteArray>()
    private var cacheBytes = 0
    private val work = ThreadPoolExecutor(2, 3, 10, TimeUnit.SECONDS, ArrayBlockingQueue(24))
    private val grants = ThreadPoolExecutor(1, 2, 10, TimeUnit.SECONDS, ArrayBlockingQueue(6))
    private val connectivity = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    private val network = object : ConnectivityManager.NetworkCallback() {
        override fun onLost(network: android.net.Network) { run { if (!wifi()) reset() } }
        override fun onCapabilitiesChanged(network: android.net.Network, capabilities: NetworkCapabilities) {
            run { if (!wifi()) reset() }
        }
    }
    private val watchingNetwork = Build.VERSION.SDK_INT >= 24 && runCatching {
        (connectivity ?: error("No network service")).registerDefaultNetworkCallback(network)
    }.isSuccess

    companion object {
        @Volatile private var rtc: PeerConnectionFactory? = null
        @Synchronized private fun factory(context: Context): PeerConnectionFactory {
            return rtc ?: run {
                PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context.applicationContext).createInitializationOptions())
                PeerConnectionFactory.builder().createPeerConnectionFactory().also { rtc = it }
            }
        }
    }

    private fun wifi(): Boolean {
        if (!watchingNetwork) return false
        val cm = connectivity ?: return false
        val connection = cm.getNetworkCapabilities(cm.activeNetwork) ?: return false
        return connection.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
            !connection.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) &&
            !connection.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
    }

    fun state(upload: Boolean, buffer: Boolean) {
        active = buffer
        permitted = upload
        if (!upload || !wifi()) reset()
    }

    private fun connection(path: String, body: JSONObject?, limit: Int): HttpsURLConnection {
        require(token.matches(Regex("[a-f0-9]{64}")))
        val c = URL("https://api.hulaquan.tv/api/v1" + path).openConnection() as HttpsURLConnection
        c.connectTimeout = limit
        c.readTimeout = limit
        c.instanceFollowRedirects = false
        c.setRequestProperty("Authorization", "Bearer " + token)
        if (body != null) {
            c.requestMethod = "POST"
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json")
            c.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
        }
        return c
    }
    private fun call(path: String, body: JSONObject, limit: Int = 1300): JSONObject {
        val c = connection(path, body, limit)
        try {
            val status = c.responseCode
            if (status == 401 || status == 403) {
                val error = runCatching { JSONObject(c.errorStream?.bufferedReader()?.use { bounded(it, 2048) } ?: "{}") }
                    .getOrNull()?.optJSONObject("error")?.optString("code")
                if (status == 401 || (path.endsWith("/grant") && error in listOf("P2P_DENIED", "P2P_REVOKED"))) throw PeerDenied()
                error("Peer authorization rejected")
            }
            require(status in 200..299)
            return if (status == 204) JSONObject() else JSONObject(c.inputStream.bufferedReader().use { bounded(it, 300_000) })
        } finally { c.disconnect() }
    }
    private fun bounded(reader: BufferedReader, limit: Int): String {
        val out = StringBuilder()
        while (true) {
            val char = reader.read()
            if (char < 0) return out.toString()
            require(out.length < limit)
            out.append(char.toChar())
        }
    }
    private fun eventLine(reader: BufferedReader): String? {
        val line = StringBuilder()
        while (true) {
            val ch = reader.read()
            if (ch < 0) return null
            if (ch == 10) return line.toString().trimEnd('\r')
            require(line.length < 16_000)
            line.append(ch.toChar())
        }
    }

    private fun reset() {
        if (room == null && stream == null) return
        room = null
        verifyKey = null
        stream?.disconnect()
        stream = null
        digests.clear()
        synchronized(cache) { cache.clear(); cacheBytes = 0 }
        links.values.toList().forEach { drop(it) }
    }

    fun close() {
        closed = true
        reset()
        if (watchingNetwork) runCatching { connectivity?.unregisterNetworkCallback(network) }
        work.shutdownNow()
        grants.shutdownNow()
    }

    private fun run(fn: () -> Unit) {
        if (!closed) runCatching { work.execute { runCatching(fn) } }
    }
    @Synchronized private fun tune(which: String) {
        if (closed || unavailable || !permitted || !active || !wifi() || revoked) return
        preferred = which
        if (room != null && which != quality) reset()
        if (room != null || System.currentTimeMillis() < retryAfter) return
        retryAfter = System.currentTimeMillis() + 12_000
        run {
            val challenge = call("/auth/verified-devices/challenge", JSONObject().put("purpose", "p2p")).getString("challenge")
            val ctx = "$playback:$which:1"
            val assertion = proof(challenge, ctx)
            val joined = call("/media-p2p/join", JSONObject().put("playback", playback).put("quality", which)
                .put("upload", true).put("proof", JSONObject().put("deviceId", device)
                    .put("challenge", challenge).put("assertion", assertion)))
            if (closed || !permitted || !wifi() || preferred != which) return@run
            val list = joined.getJSONArray("segments")
            digests.clear()
            for (i in 0 until list.length()) {
                val item = list.getJSONObject(i)
                digests[item.getString("segment")] = Digest(item.getInt("bytes"), item.getString("sha256"))
            }
            verifyKey = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(
                Base64.decode(joined.getString("publicKey"), Base64.DEFAULT)))
            quality = which
            room = joined
            val c = connection("/media-p2p/" + joined.getString("peer") + "/events", null, 8000)
            stream = c
            try {
                c.inputStream.bufferedReader().use { reader ->
                    while (!closed && room === joined && permitted && wifi()) {
                        val line = eventLine(reader) ?: break
                        if (line.startsWith("data: ")) signal(joined, JSONObject(line.substring(6)))
                    }
                }
            } finally {
                c.disconnect()
                if (room === joined) reset()
            }
        }
    }

    private fun sendSignal(joined: JSONObject, other: String, type: String, value: String) = run {
        if (room === joined)
            call("/media-p2p/" + joined.getString("peer") + "/signal",
                JSONObject().put("to", other).put("type", type).put("data", value))
    }
    private abstract class Description : SdpObserver {
        override fun onCreateSuccess(sdp: SessionDescription) {}
        override fun onSetSuccess() {}
        override fun onCreateFailure(error: String) {}
        override fun onSetFailure(error: String) {}
    }
    private fun offer(joined: JSONObject, link: Link, answer: Boolean) {
        val cb = object : Description() {
            override fun onCreateSuccess(sdp: SessionDescription) {
                link.pc.setLocalDescription(object : Description() {
                    override fun onSetSuccess() = sendSignal(joined, link.id, if (answer) "answer" else "offer", sdp.description)
                }, sdp)
            }
        }
        if (answer) link.pc.createAnswer(cb, MediaConstraints()) else link.pc.createOffer(cb, MediaConstraints())
    }
    private fun signal(joined: JSONObject, event: JSONObject) {
        when (val name = event.getString("type")) {
            "revoked" -> { revoked = true; reset() }
            "reset" -> reset()
            "peers" -> {
                val list = event.getJSONArray("peers")
                val ids = HashSet<String>()
                for (i in 0 until list.length()) {
                    val info = list.getJSONObject(i)
                    val id = info.getString("peer")
                    ids.add(id)
                    val link = links[id]
                    if (link != null) link.upload = info.getBoolean("upload")
                    else if (links.size < 2 && joined.getString("peer") < id && info.getBoolean("upload")) {
                        makeLink(joined, id)?.let {
                            attach(joined, it, it.pc.createDataChannel("ciphertext", DataChannel.Init()))
                            offer(joined, it, false)
                        }
                    }
                }
                links.values.toList().filter { it.id !in ids }.forEach { drop(it) }
            }
            "offer", "answer", "ice" -> {
                val id = event.getString("from")
                val l = links[id] ?: (if (links.size < 2 && name != "answer") makeLink(joined, id) else null) ?: return
                val data = event.getString("data")
                if (name == "ice") {
                    if (data.contains(" typ relay")) return
                    val ice = IceCandidate("0", 0, data)
                    synchronized(l) {
                        if (l.pc.remoteDescription != null) l.pc.addIceCandidate(ice)
                        else if (l.ice.size < 24) l.ice.add(ice)
                    }
                } else {
                    l.pc.setRemoteDescription(object : Description() {
                        override fun onSetSuccess() {
                            synchronized(l) {
                                l.ice.forEach { l.pc.addIceCandidate(it) }
                                l.ice.clear()
                            }
                            if (name == "offer") offer(joined, l, true)
                        }
                    }, SessionDescription(if (name == "offer") SessionDescription.Type.OFFER else SessionDescription.Type.ANSWER, data))
                }
            }
        }
    }
    private fun makeLink(joined: JSONObject, id: String): Link? {
        val stun = joined.optString("stun")
        val servers = if (stun.startsWith("stun:")) listOf(PeerConnection.IceServer.builder(stun).createIceServer()) else emptyList()
        val factory = try { factory(context) } catch (_: LinkageError) {
            unavailable = true
            reset()
            return null
        } catch (_: RuntimeException) {
            unavailable = true
            reset()
            return null
        }
        val pc = factory.createPeerConnection(PeerConnection.RTCConfiguration(servers), object : PeerConnection.Observer {
            override fun onSignalingChange(state: PeerConnection.SignalingState) {}
            override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) {
                if (state == PeerConnection.IceConnectionState.FAILED || state == PeerConnection.IceConnectionState.CLOSED)
                    run { links[id]?.let { drop(it) } }
            }
            override fun onIceConnectionReceivingChange(receiving: Boolean) {}
            override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) {}
            override fun onIceCandidate(candidate: IceCandidate) {
                if (!candidate.sdp.contains(" typ relay"))
                    sendSignal(joined, id, "ice", candidate.sdp)
            }
            override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) {}
            override fun onAddStream(stream: MediaStream) {}
            override fun onRemoveStream(stream: MediaStream) {}
            override fun onDataChannel(dc: DataChannel) { links[id]?.let { attach(joined, it, dc) } }
            override fun onRenegotiationNeeded() {}
            override fun onAddTrack(receiver: RtpReceiver, streams: Array<out MediaStream>) {}
        }) ?: return null
        return Link(id, pc).also { links[id] = it }
    }
    private fun drop(link: Link) {
        if (!links.remove(link.id, link)) return
        link.incoming?.done?.countDown()
        link.channel?.unregisterObserver()
        link.channel?.close()
        link.pc.close()
        link.pc.dispose()
    }
    private fun attach(joined: JSONObject, link: Link, channel: DataChannel?) {
        if (channel == null) return
        if (channel.label() != "ciphertext" || link.channel != null) { channel.close(); return }
        link.channel = channel
        channel.registerObserver(object : DataChannel.Observer {
            override fun onBufferedAmountChange(previous: Long) {}
            override fun onStateChange() {}
            override fun onMessage(buffer: DataChannel.Buffer) {
                if (closed || room !== joined) return
                val size = buffer.data.remaining()
                if (buffer.binary) {
                    val incoming = link.incoming ?: return
                    if (size > 16384 || incoming.data.size() + size > incoming.length) {
                        incoming.done.countDown()
                        run { drop(link) }
                        return
                    }
                    incoming.data.write(ByteArray(size).also { buffer.data.get(it) })
                    if (incoming.data.size() == incoming.length) {
                        incoming.result = incoming.data.toByteArray()
                        incoming.done.countDown()
                    }
                } else if (size <= 2048) {
                    val s = ByteArray(size).also { buffer.data.get(it) }.toString(Charsets.UTF_8)
                    if (s == "miss") link.incoming?.done?.countDown()
                    else run { sendCiphertext(joined, link, channel, s) }
                }
            }
        })
    }
    private fun signed(raw: String, joined: JSONObject): Ticket {
        val parts = raw.split('.')
        require(parts.size == 3 && raw.length <= 2048)
        val rawSig = Base64.decode(parts[2], Base64.URL_SAFE or Base64.NO_WRAP)
        require(rawSig.size == 64)
        val der = ByteArrayOutputStream()
        for (i in 0..1) {
            val n = java.math.BigInteger(1, rawSig.copyOfRange(i*32, i*32+32)).toByteArray()
            der.write(2); der.write(n.size); der.write(n)
        }
        val asn = byteArrayOf(48, der.size().toByte()) + der.toByteArray()
        require(Signature.getInstance("SHA256withECDSA").run {
            initVerify(verifyKey ?: error("No signing key"))
            update((parts[0] + "." + parts[1]).toByteArray(Charsets.UTF_8))
            verify(asn)
        })
        val obj = JSONObject(Base64.decode(parts[1], Base64.URL_SAFE or Base64.NO_WRAP).toString(Charsets.UTF_8))
        val until = obj.getLong("expires")
        require(obj.getInt("v") == 1 && obj.getString("room") == joined.getString("room") && until > System.currentTimeMillis())
        return Ticket(obj.getString("from"), obj.getString("to"), obj.getString("segment"),
            obj.getInt("bytes"), obj.getString("sha256"), until)
    }
    private fun sendCiphertext(joined: JSONObject, link: Link, channel: DataChannel, raw: String) {
        synchronized(link) { if (link.sending) return; link.sending = true }
        try {
            val t = signed(raw, joined)
            val bytes = synchronized(cache) { cache[t.segment] }
            require(t.from == joined.getString("peer") && t.to == link.id && bytes?.size == t.bytes && permitted && wifi())
            call("/media-p2p/" + t.from + "/consume", JSONObject().put("ticket", raw))
            requireNotNull(bytes)
            var offset = 0
            while (offset < bytes.size) {
                require(room === joined && permitted && wifi() && System.currentTimeMillis() < t.until)
                if (channel.bufferedAmount() > 262144) { Thread.sleep(12); continue }
                val end = minOf(bytes.size, offset + 16384)
                require(channel.send(DataChannel.Buffer(ByteBuffer.wrap(bytes.copyOfRange(offset, end)), true)))
                offset = end
            }
        } catch (_: Exception) {
            if (room === joined && channel.state() == DataChannel.State.OPEN)
                channel.send(DataChannel.Buffer(ByteBuffer.wrap("miss".toByteArray()), false))
        } finally { synchronized(link) { link.sending = false } }
    }
    private fun valid(bytes: ByteArray, expected: Digest) = bytes.size == expected.bytes &&
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) } == expected.hash

    fun remember(name: String, bytes: ByteArray) {
        val current = room ?: return
        val expected = digests[name] ?: return
        if (permitted && bytes.size <= 8_388_608) run {
            if (!valid(bytes, expected)) return@run
            synchronized(cache) {
                if (room !== current || cache.containsKey(name)) return@run
                while (cacheBytes + bytes.size > 8_388_608 || cache.size >= 12) {
                    val it = cache.entries.iterator()
                    cacheBytes -= it.next().value.size
                    it.remove()
                }
                cache[name] = bytes
                cacheBytes += bytes.size
            }
        }
    }

    fun download(name: String, buffered: Boolean): ByteArray? {
        if (revoked) throw PeerDenied()
        if (!active || !permitted || !wifi()) return null
        val which = if (name >= "seg10000.ts") "480p" else "720p"
        tune(which)
        if (!buffered) return null
        val joined = room ?: return null
        if (which != quality) return null
        val expected = digests[name] ?: return null
        if (expected.bytes !in 1..8_388_608) return null
        val l = links.values.firstOrNull { it.upload && it.incoming == null && it.channel?.state() == DataChannel.State.OPEN } ?: return null
        val dc = l.channel ?: return null
        val task = FutureTask<ByteArray?> {
            val from = l.id
            val to = joined.getString("peer")
            val raw = call("/media-p2p/" + to + "/grant", JSONObject().put("from", from).put("segment", name), 1400).getString("ticket")
            val t = signed(raw, joined)
            if (t.to != to || t.from != from || t.segment != name || t.bytes != expected.bytes || t.hash != expected.hash || room !== joined)
                return@FutureTask null
            val incoming = Incoming(expected.bytes)
            synchronized(l) {
                if (l.incoming != null) return@FutureTask null
                l.incoming = incoming
            }
            try {
                require(dc.send(DataChannel.Buffer(ByteBuffer.wrap(raw.toByteArray()), false)))
                if (!incoming.done.await(1400, TimeUnit.MILLISECONDS)) return@FutureTask null
                val data = incoming.result ?: return@FutureTask null
                if (room === joined && active && wifi() && System.currentTimeMillis() < t.until && valid(data, expected)) data else null
            } finally { l.incoming = null }
        }
        return try {
            grants.execute(task)
            task.get(1500, TimeUnit.MILLISECONDS)?.also { remember(name, it) }
        } catch (e: Exception) {
            task.cancel(true)
            run { drop(l) }
            if (e.cause is PeerDenied) { revoked = true; reset(); throw PeerDenied() }
            null
        }
    }
}
