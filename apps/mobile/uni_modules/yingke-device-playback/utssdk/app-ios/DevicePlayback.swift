import CryptoKit
import DeviceCheck
import Foundation
import Network
import Security
import UIKit

private enum DevicePlaybackError: Error { case invalid }

@objc public final class DevicePlayback: NSObject {
    fileprivate static let queue = DispatchQueue(label: "tv.hulaquan.device-playback")
    private static let failure = "{\"error\":\"DEVICE_UNSUPPORTED\"}"
    private static var current: EncryptedMediaSession?
    private static let attest = DCAppAttestService.shared

    @objc public static func handle(_ input: String, _ callback: @escaping (String) -> Void) {
        queue.async {
            func complete(_ values: [String: Any]?) {
                let data = values.flatMap { try? JSONSerialization.data(withJSONObject: $0) }
                let result = data.flatMap { String(data: $0, encoding: .utf8) } ?? failure
                DispatchQueue.main.async { callback(result) }
            }
            guard let data = input.data(using: .utf8),
                  let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                  let operation = request["operation"] as? String else { complete(nil); return }
            let account = request["account"] as? String ?? ""
            do {
                switch operation {
                case "openStore":
                    guard let raw = request["url"] as? String,
                          raw.range(of: "^https://apps\\.apple\\.com/app/id[0-9]{5,16}$", options: .regularExpression) != nil,
                          let url = URL(string: raw) else { complete(nil); return }
                    DispatchQueue.main.async {
                        UIApplication.shared.open(url, options: [:]) { opened in
                            complete(opened ? [:] : nil)
                        }
                    }
                case "attest":
                    guard attest.isSupported, let challenge = request["challenge"] as? String,
                          challenge.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
                        complete(nil); return
                    }
                    let mediaKey = try signingKey(account, create: true)
                    guard let publicKey = SecKeyCopyPublicKey(mediaKey),
                          let raw = SecKeyCopyExternalRepresentation(publicKey, nil) as Data?,
                          raw.count == 65 else { complete(nil); return }
                    var spki = Data([0x30,0x59,0x30,0x13,0x06,0x07,0x2A,0x86,0x48,0xCE,0x3D,0x02,0x01,
                                     0x06,0x08,0x2A,0x86,0x48,0xCE,0x3D,0x03,0x01,0x07,0x03,0x42,0x00])
                    spki.append(raw)
                    let mediaPublicKey = encode(spki)
                    let hash = Data(SHA256.hash(data: Data((challenge + "\n" + mediaPublicKey).utf8)))
                    attest.generateKey { id, _ in
                        guard let id = id else { complete(nil); return }
                        attest.attestKey(id, clientDataHash: hash) { proof, _ in
                            guard let proof = proof, putKeyId(account, id) else { complete(nil); return }
                            complete(["platform": "ios", "keyId": id, "attestation": proof.base64EncodedString(),
                                      "mediaPublicKey": mediaPublicKey])
                        }
                    }
                case "proof":
                    guard let id = keyId(account), let payload = request["payload"] as? String else {
                        complete(nil); return
                    }
                    attest.generateAssertion(id, clientDataHash: Data(SHA256.hash(data: Data(payload.utf8)))) { proof, _ in
                        complete(proof.map { ["assertion": encode($0)] })
                    }
                case "play":
                    let session = try EncryptedMediaSession(request)
                    current?.close()
                    current = session
                    session.start { url in complete(url.map { ["url": $0] }) }
                case "renew":
                    guard let session = current, session.id == request["id"] as? String,
                          let lease = request["lease"] as? String, let expires = request["expires"] as? Double else {
                        complete(nil); return
                    }
                    session.lease = lease
                    session.expires = expires
                    complete([:])
                case "stop":
                    if current?.id == request["id"] as? String { current?.close(); current = nil }
                    complete([:])
                case "stopAll":
                    current?.close()
                    current = nil
                    complete([:])
                default: complete(nil)
                }
            } catch { complete(nil) }
        }
    }

    private static func keyIdQuery(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "tv.hulaquan.device-attest.v1", kSecAttrAccount as String: account]
    }

    private static func keyId(_ account: String) -> String? {
        var query = keyIdQuery(account)
        query[kSecReturnData as String] = true
        var stored: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &stored) == errSecSuccess,
              let data = stored as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func putKeyId(_ account: String, _ id: String) -> Bool {
        var query = keyIdQuery(account)
        SecItemDelete(query as CFDictionary)
        query[kSecValueData as String] = Data(id.utf8)
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(query as CFDictionary, nil) == errSecSuccess
    }

    fileprivate static func signingKey(_ account: String, create: Bool = false) throws -> SecKey {
        guard UUID(uuidString: account) != nil else { throw DevicePlaybackError.invalid }
        let tag = Data(("tv.hulaquan.media-signature.v1." + account).utf8)
        let query: [String: Any] = [kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag,
                                    kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom]
        var result: CFTypeRef?
        var search = query
        search[kSecReturnRef as String] = true
        if SecItemCopyMatching(search as CFDictionary, &result) == errSecSuccess,
           let existing = result, CFGetTypeID(existing) == SecKeyGetTypeID() {
            return (existing as! SecKey)
        }
        guard create,
              let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage, nil),
              let key = SecKeyCreateRandomKey([kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
                 kSecAttrKeySizeInBits as String: 256, kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
                 kSecPrivateKeyAttrs as String: [kSecAttrIsPermanent as String: true,
                 kSecAttrApplicationTag as String: tag, kSecAttrAccessControl as String: access]] as CFDictionary, nil)
        else { throw DevicePlaybackError.invalid }
        return key
    }

    fileprivate static func encode(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    fileprivate static func random() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 16)
        let count = bytes.count
        guard SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess
        else { throw DevicePlaybackError.invalid }
        return hex(bytes)
    }

    fileprivate static func hex<T: Sequence>(_ data: T) -> String where T.Element == UInt8 {
        data.map { String(format: "%02x", $0) }.joined()
    }
}

private final class EncryptedMediaSession: NSObject, URLSessionTaskDelegate {
    let id: String
    private let key: SecKey
    private let prefix: String
    private let secret: String
    private let cache: URL
    private let directory: URL
    private let listener: NWListener
    private var connections = [ObjectIdentifier: NWConnection]()
    private var live = true
    var lease: String
    var expires: Double
    private lazy var network: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 7
        config.timeoutIntervalForResource = 12
        config.urlCache = nil
        config.httpShouldSetCookies = false
        return URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }()

    init(_ values: [String: Any]) throws {
        guard let id = values["id"] as? String, let account = values["account"] as? String,
              let url = (values["url"] as? String).flatMap(URL.init(string:)),
              let lease = values["lease"] as? String, let expires = values["expires"] as? Double,
              url.scheme == "https", url.host == "media.hulaquan.tv", url.port == nil,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path.range(of: "^/media/v2/[a-f0-9-]{36}/index\\.m3u8$", options: .regularExpression) != nil
        else { throw DevicePlaybackError.invalid }
        self.id = id
        self.lease = lease
        self.expires = expires
        self.key = try DevicePlayback.signingKey(account)
        self.prefix = String(url.path.dropLast("index.m3u8".count))
        self.secret = "/" + (try DevicePlayback.random()) + "/"
        self.cache = try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("hulahoop-encrypted-media", isDirectory: true)
        self.directory = cache.appendingPathComponent(url.deletingLastPathComponent().lastPathComponent, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        self.listener = try NWListener(using: parameters)
        super.init()
    }

    func start(_ ready: @escaping (String?) -> Void) {
        var reported = false
        listener.stateUpdateHandler = { [weak self] state in
            guard let self = self, !reported else { return }
            switch state {
            case .ready:
                reported = true
                ready(self.listener.port.map { "http://127.0.0.1:\($0.rawValue)\(self.secret)index.m3u8" })
            case .failed, .cancelled:
                reported = true
                ready(nil)
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            guard let self = self, self.live, self.connections.count < 8 else { connection.cancel(); return }
            self.connections[ObjectIdentifier(connection)] = connection
            connection.start(queue: DevicePlayback.queue)
            self.receive(connection, Data())
            DevicePlayback.queue.asyncAfter(deadline: .now() + 15) { [weak self] in self?.finish(connection) }
        }
        listener.start(queue: DevicePlayback.queue)
    }

    func close() {
        live = false
        listener.cancel()
        for connection in connections.values { connection.cancel() }
        connections.removeAll()
        network.invalidateAndCancel()
    }

    private func finish(_ connection: NWConnection) {
        connections.removeValue(forKey: ObjectIdentifier(connection))
        connection.cancel()
    }

    private func receive(_ connection: NWConnection, _ pending: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { [weak self] data, _, end, error in
            guard let self = self else { connection.cancel(); return }
            var request = pending
            if let data = data { request.append(data) }
            guard error == nil, request.count <= 8192 else { self.finish(connection); return }
            if request.range(of: Data("\r\n\r\n".utf8)) != nil, let text = String(data: request, encoding: .utf8) {
                self.serve(connection, text)
            } else if end { self.finish(connection) } else { self.receive(connection, request) }
        }
    }

    private func serve(_ connection: NWConnection, _ text: String) {
        let lines = text.components(separatedBy: "\r\n")
        let first = lines[0].split(separator: " ")
        guard first.count == 3, first[0] == "GET" || first[0] == "HEAD",
              first[1].hasPrefix(secret), live, expires > Date().timeIntervalSince1970 * 1000 else {
            send(connection, status: "403 Forbidden"); return
        }
        let file = String(first[1].dropFirst(secret.count))
        guard file.range(of: "^((?:index|480p|master(?:-low)?)\\.m3u8|key|seg[0-9]{5}\\.ts)$", options: .regularExpression) != nil else {
            send(connection, status: "404 Not Found"); return
        }
        let range = lines.first { $0.lowercased().hasPrefix("range:") }?.dropFirst(6).trimmingCharacters(in: .whitespaces)
        let head = first[0] == "HEAD"
        let encrypted = file.hasPrefix("seg")
        let stored = directory.appendingPathComponent(file)
        if encrypted, let cached = try? Data(contentsOf: stored), !cached.isEmpty, cached.count <= 8_388_608 {
            try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: stored.path)
            deliver(connection, file: file, bytes: cached, range: range, head: head)
            return
        }
        do {
            let path = prefix + file
            guard let url = URL(string: "https://media.hulaquan.tv" + path) else { throw DevicePlaybackError.invalid }
            var request = URLRequest(url: url)
            let time = String(Int(Date().timeIntervalSince1970))
            let nonce = try DevicePlayback.random()
            let payload = ["yk-media-proof-v1", "GET", path, time, nonce, DevicePlayback.hex(SHA256.hash(data: Data(lease.utf8)))].joined(separator: "\n")
            guard let der = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, Data(payload.utf8) as CFData, nil),
                  let signature = try? P256.Signing.ECDSASignature(derRepresentation: der as Data)
            else { throw DevicePlaybackError.invalid }
            request.setValue(lease, forHTTPHeaderField: "X-Media-Lease")
            request.setValue(time, forHTTPHeaderField: "X-Media-Time")
            request.setValue(nonce, forHTTPHeaderField: "X-Media-Nonce")
            request.setValue(DevicePlayback.encode(signature.rawRepresentation), forHTTPHeaderField: "X-Media-Proof")
            let finish: (Data?) -> Void = { [weak self] bytes in
                DevicePlayback.queue.async {
                    guard let self = self, self.live, self.expires > Date().timeIntervalSince1970 * 1000,
                          let bytes = bytes, self.connections[ObjectIdentifier(connection)] != nil else {
                        self?.send(connection, status: "503 Service Unavailable"); return
                    }
                    if encrypted {
                        try? bytes.write(to: stored, options: .atomic)
                        self.trimCache()
                    }
                    self.deliver(connection, file: file, bytes: bytes, range: range, head: head)
                }
            }
            if file == "key" {
                network.dataTask(with: request) { bytes, response, error in
                    finish(error == nil && (response as? HTTPURLResponse)?.statusCode == 200 && bytes?.count == 16 ? bytes : nil)
                }.resume()
                return
            }
            network.downloadTask(with: request) { location, response, error in
                let limit = encrypted ? 8_388_608 : 262_144
                let bytes: Data?
                if let location = location, error == nil, (response as? HTTPURLResponse)?.statusCode == 200,
                   let size = try? location.resourceValues(forKeys: [.fileSizeKey]).fileSize,
                   size > 0, size <= limit {
                    bytes = try? Data(contentsOf: location)
                } else { bytes = nil }
                finish(bytes)
            }.resume()
        } catch { send(connection, status: "503 Service Unavailable") }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    private func deliver(_ connection: NWConnection, file: String, bytes: Data, range: String?, head: Bool) {
        var start = 0, end = bytes.count - 1
        var status = "200 OK", extra = ""
        if let range = range {
            let bounds = range.dropFirst(6).split(separator: "-", omittingEmptySubsequences: false)
            guard range.hasPrefix("bytes="), bounds.count == 2, let first = Int(bounds[0]), first >= 0,
                  first < bytes.count, let last = bounds[1].isEmpty ? end : Int(bounds[1]), last >= first else {
                send(connection, status: "416 Range Not Satisfiable"); return
            }
            start = first
            end = min(last, end)
            status = "206 Partial Content"
            extra = "Content-Range: bytes \(start)-\(end)/\(bytes.count)\r\n"
        }
        let mime = file.hasSuffix(".m3u8") ? "application/vnd.apple.mpegurl" : (file == "key" ? "application/octet-stream" : "video/mp2t")
        send(connection, status: status, mime: mime, length: end - start + 1, extra: extra,
             data: head ? nil : bytes.subdata(in: start..<(end + 1)))
    }

    private func send(_ connection: NWConnection, status: String, mime: String = "text/plain",
                      length: Int = 0, extra: String = "", data: Data? = nil) {
        var payload = Data("HTTP/1.1 \(status)\r\nContent-Type: \(mime)\r\nContent-Length: \(length)\r\n\(extra)Cache-Control: no-store\r\nConnection: close\r\n\r\n".utf8)
        if let data = data { payload.append(data) }
        connection.send(content: payload, completion: .contentProcessed { [weak self] _ in self?.finish(connection) })
    }

    private func trimCache() {
        let keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey, .isRegularFileKey]
        guard let files = FileManager.default.enumerator(at: cache, includingPropertiesForKeys: Array(keys)) else { return }
        let entries = files.compactMap { item -> (URL, Int, Date)? in
            guard let path = item as? URL, let info = try? path.resourceValues(forKeys: keys),
                  info.isRegularFile == true, let size = info.fileSize else { return nil }
            return (path, size, info.contentModificationDate ?? .distantPast)
        }.sorted { $0.2 < $1.2 }
        var bytes = entries.reduce(0) { $0 + $1.1 }
        var count = entries.count
        for (path, size, _) in entries {
            if bytes <= 128 * 1024 * 1024 && count <= 1024 { break }
            if (try? FileManager.default.removeItem(at: path)) != nil { bytes -= size; count -= 1 }
        }
    }
}
