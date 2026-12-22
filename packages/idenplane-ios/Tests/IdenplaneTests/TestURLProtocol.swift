import Foundation

final class TestURLProtocol: URLProtocol {
    struct Reply {
        let status: Int
        var headers: [String: String] = [:]
        var body: String = "{}"
        var beforeResponse: (@Sendable () -> Void)? = nil
    }

    final class Exchanges: @unchecked Sendable {
        private let lock = NSLock()
        private var replies: [Reply] = []
        private var seen: [URLRequest] = []

        func configure(_ replies: [Reply]) {
            lock.lock()
            defer { lock.unlock() }
            self.replies = replies
            seen = []
        }

        func next(_ request: URLRequest) -> Reply? {
            lock.lock()
            defer { lock.unlock() }
            seen.append(request)
            return replies.isEmpty ? nil : replies.removeFirst()
        }

        func requests() -> [URLRequest] {
            lock.lock()
            defer { lock.unlock() }
            return seen
        }
    }

    static let exchanges = Exchanges()

    static func session(_ replies: [Reply]) -> URLSession {
        exchanges.configure(replies)
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [TestURLProtocol.self]
        return URLSession(configuration: config)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let reply = Self.exchanges.next(request), let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: reply.status,
                                             httpVersion: "HTTP/1.1", headerFields: reply.headers) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        reply.beforeResponse?()
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(reply.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
