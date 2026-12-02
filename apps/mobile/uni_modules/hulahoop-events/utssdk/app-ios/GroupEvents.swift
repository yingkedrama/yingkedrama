import Foundation

@objc public final class GroupEvents: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    // Lifecycle operations and URLSession delegates are dispatched to the main queue.
    nonisolated(unsafe) private static var streams: [String: GroupEvents] = [:]
    private let chunk: (String) -> Void
    private let end: (Int) -> Void
    private let id: String
    private var session: URLSession?
    private var status = 0
    private var pending = Data()

    private init(_ id: String, _ chunk: @escaping (String) -> Void, _ end: @escaping (Int) -> Void) {
        self.id = id
        self.chunk = chunk
        self.end = end
    }

    @objc public static func start(_ id: String, _ endpoint: String, _ token: String,
                                  _ chunk: @escaping (String) -> Void, _ end: @escaping (Int) -> Void) {
        DispatchQueue.main.async {
            Self.stopOnMain(id)
            guard let url = URL(string: endpoint) else { end(0); return }
            let stream = Self(id, chunk, end)
            Self.streams[id] = stream
            let config = URLSessionConfiguration.ephemeral
            config.timeoutIntervalForRequest = 25
            config.timeoutIntervalForResource = 55
            let session = URLSession(configuration: config, delegate: stream, delegateQueue: .main)
            stream.session = session
            var request = URLRequest(url: url)
            request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
            request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
            session.dataTask(with: request).resume()
        }
    }

    @objc public static func stop(_ id: String) {
        DispatchQueue.main.async { Self.stopOnMain(id) }
    }

    private static func stopOnMain(_ id: String) {
        Self.streams.removeValue(forKey: id)?.session?.invalidateAndCancel()
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask,
                           willPerformHTTPRedirection response: HTTPURLResponse,
                           newRequest request: URLRequest,
                           completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask,
                           didReceive response: URLResponse,
                           completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 200 && response.mimeType != "text/event-stream" { status = 0 }
        completionHandler(status == 200 ? .allow : .cancel)
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard Self.streams[id] === self else { return }
        pending.append(data)
        // Forward complete UTF-8 lines so split multibyte characters survive packet boundaries.
        if let line = pending.lastIndex(of: 10) {
            let finish = pending.index(after: line)
            chunk(String(decoding: pending[..<finish], as: UTF8.self))
            pending.removeSubrange(..<finish)
        }
        if pending.count > 16384 { dataTask.cancel() }
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        session.finishTasksAndInvalidate()
        guard Self.streams[id] === self else { return }
        Self.streams.removeValue(forKey: id)
        end(error != nil && status == 200 ? 0 : status)
    }
}
