package uts.sdk.modules.hulahoopEvents

import android.os.Handler
import android.os.Looper
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap

object GroupEvents {
    private val callbacks = Handler(Looper.getMainLooper())
    private val streams = ConcurrentHashMap<String, Stream>()

    private class Stream {
        @Volatile var connection: HttpURLConnection? = null
        @Volatile var stopped = false
    }

    fun start(id: String, endpoint: String, token: String, chunk: (String) -> Unit, end: (Int) -> Unit) {
        stop(id)
        val stream = Stream()
        streams[id] = stream
        Thread({
            var status = 0
            try {
                val connection = URL(endpoint).openConnection() as HttpURLConnection
                stream.connection = connection
                if (stream.stopped) return@Thread
                connection.instanceFollowRedirects = false
                connection.connectTimeout = 10_000
                connection.readTimeout = 25_000
                connection.setRequestProperty("Authorization", "Bearer $token")
                connection.setRequestProperty("Accept", "text/event-stream")
                status = connection.responseCode
                if (status == 200) {
                    val contentType = connection.contentType.orEmpty()
                    if (!contentType.startsWith("text/event-stream")) status = 0
                    else connection.inputStream.reader(Charsets.UTF_8).use { reader ->
                        val buffer = CharArray(1024)
                        while (!stream.stopped) {
                            val count = reader.read(buffer)
                            if (count == -1) break
                            val text = String(buffer, 0, count)
                            callbacks.post { if (!stream.stopped) chunk(text) }
                        }
                    }
                }
            } catch (_: Exception) {
                status = 0
            } finally {
                stream.connection?.disconnect()
                streams.remove(id, stream)
                val result = status
                callbacks.post { if (!stream.stopped) end(result) }
            }
        }, "hulahoop-events").start()
    }

    fun stop(id: String) {
        val stream = streams.remove(id) ?: return
        stream.stopped = true
        stream.connection?.let { connection ->
            Thread({ connection.disconnect() }, "hulahoop-events-stop").start()
        }
    }
}
