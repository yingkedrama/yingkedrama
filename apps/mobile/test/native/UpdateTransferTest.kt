package uts.sdk.modules.yingkeUpdate

import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import java.net.URL
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicInteger

fun main(args: Array<String>) {
    val directory = Files.createTempDirectory(File(args[0]).toPath(), "transfer-").toFile()
    val bytes = ByteArray(200000) { (it * 31).toByte() }
    val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    val calls = mutableListOf<String?>()
    val forbidden = AtomicInteger(0)
    val failures = AtomicInteger(0)
    server.createContext("/range") { e ->
        val range = e.requestHeaders.getFirst("Range"); calls.add(range)
        val offset = range?.removePrefix("bytes=")?.removeSuffix("-")?.toInt() ?: 0
        if (offset > 0) e.responseHeaders.add("Content-Range", "bytes $offset-${bytes.lastIndex}/${bytes.size}")
        e.sendResponseHeaders(if (offset > 0) 206 else 200, (bytes.size - offset).toLong())
        e.responseBody.use { it.write(bytes, offset, bytes.size - offset) }
    }
    server.createContext("/interrupted") { e ->
        val range = e.requestHeaders.getFirst("Range"); calls.add(range)
        val offset = range?.removePrefix("bytes=")?.removeSuffix("-")?.toInt() ?: 0
        if (offset > 0) e.responseHeaders.add("Content-Range", "bytes $offset-${bytes.lastIndex}/${bytes.size}")
        e.sendResponseHeaders(if (offset > 0) 206 else 200, if (offset == 0) 0 else (bytes.size - offset).toLong())
        try { e.responseBody.use { it.write(bytes, offset, if (offset == 0) 4096 else bytes.size - offset) } } catch (_: Exception) { e.close() }
    }
    server.createContext("/restart") { e -> calls.add(e.requestHeaders.getFirst("Range")); e.sendResponseHeaders(200, bytes.size.toLong()); e.responseBody.use { it.write(bytes) } }
    server.createContext("/redirect") { e -> e.responseHeaders.add("Location", "/forbidden"); e.sendResponseHeaders(302, -1); e.close() }
    server.createContext("/forbidden") { e -> forbidden.incrementAndGet(); e.sendResponseHeaders(200, bytes.size.toLong()); e.responseBody.use { it.write(bytes) } }
    server.createContext("/bad-range") { e -> e.responseHeaders.add("Content-Range", "bytes 0-${bytes.lastIndex}/${bytes.size}"); e.sendResponseHeaders(206, bytes.size.toLong()); e.responseBody.use { it.write(bytes) } }
    server.createContext("/expired") { e -> failures.incrementAndGet(); e.sendResponseHeaders(403, -1); e.close() }
    server.createContext("/busy") { e -> failures.incrementAndGet(); e.sendResponseHeaders(503, -1); e.close() }
    server.createContext("/oversize") { e -> e.sendResponseHeaders(200, 0); try { e.responseBody.use { it.write(bytes) } } catch (_: Exception) { e.close() } }
    server.start()
    var count = 0
    fun test(name: String, run: () -> Unit) { calls.clear(); failures.set(0); run(); count++; println("PASS $name") }
    fun file(name: String) = File(directory, name)
    fun transfer(path: String, target: File, expected: Long = bytes.size.toLong(), deadline: Long = System.currentTimeMillis() + 5000, active: () -> Boolean = { true }, progress: (Int) -> Unit = {}) {
        UpdateTransfer.download(URL("http://127.0.0.1:${server.address.port}$path"), target, expected, deadline,
            { System.currentTimeMillis() }, active, {}, progress, {})
    }
    fun fail(run: () -> Unit): Exception { try { run() } catch (e: Exception) { return e }; error("Expected failure") }
    try {
        test("complete transfer preserves exact bytes") { val f=file("full"); transfer("/range",f); check(f.readBytes().contentEquals(bytes)); check(calls == listOf(null)) }
        test("existing partial file resumes from its byte boundary") { val f=file("resume");f.writeBytes(bytes.copyOf(10000));transfer("/range",f);check(calls==listOf("bytes=10000-"));check(f.readBytes().contentEquals(bytes)) }
        test("interrupted response retries only remaining bytes") { val f=file("retry");transfer("/interrupted",f);check(calls==listOf(null,"bytes=4096-"));check(f.readBytes().contentEquals(bytes)) }
        test("server ignoring Range restarts without duplicated bytes") { val f=file("restart");f.writeBytes(bytes.copyOf(10000));transfer("/restart",f);check(f.readBytes().contentEquals(bytes)) }
        test("redirects are never followed") { fail { transfer("/redirect",file("redirect")) };check(forbidden.get()==0) }
        test("incorrect Content-Range preserves prior partial bytes") { val f=file("bad");f.writeBytes(bytes.copyOf(10000));fail { transfer("/bad-range",f) };check(f.length()==10000L) }
        test("expired authorization stops without retries and preserves partial") { val f=file("expired");f.writeBytes(bytes.copyOf(10000));check(fail { transfer("/expired",f) } is UpdateTransfer.LinkExpired);check(failures.get()==1);check(f.length()==10000L) }
        test("retry budget is bounded to four requests") { fail { transfer("/busy",file("busy")) };check(failures.get()==4) }
        test("chunked oversized responses never write beyond the approved size") { val f=file("over");fail { transfer("/oversize",f,100) };check(f.length()<=100) }
        test("cancellation stops the transfer and retains resumable bytes") { var active=true;val f=file("cancel");fail { transfer("/range",f,active={active},progress={active=false}) };check(f.length() in 1 until bytes.size.toLong()) }
        test("deadline expiration makes no request") { check(fail { transfer("/range",file("deadline"),deadline=0) } is SocketTimeoutException);check(calls.isEmpty()) }
        test("already complete partial does not fetch again before caller verifies") { val f=file("complete");f.writeBytes(bytes);transfer("/range",f);check(calls.isEmpty());check(f.readBytes().contentEquals(bytes)) }
        println("Native transfer tests passed: $count")
    } finally { server.stop(0); directory.deleteRecursively() }
}
