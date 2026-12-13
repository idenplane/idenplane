import CryptoKit
import Foundation
import XCTest
@testable import Idenplane

final class DpopTests: XCTestCase {
    private let tokenURL = URL(string: "https://id.example/token")!
    private let userinfoURL = URL(string: "https://id.example/userinfo")!

    @MainActor
    func testConcurrentRefreshSendsOneTokenRequest() async throws {
        let realm = "refresh-test"
        let clientId = UUID().uuidString
        let config = AuthConfig(serverUrl: URL(string: "https://id.example")!, realm: realm, clientId: clientId,
                                redirectUri: "test.app://callback", autoRefresh: false)
        let storage = TokenStorage(realm: realm, clientId: clientId)
        defer { storage.clear() }
        storage.refreshToken = "old-refresh-token"
        let session = testSession([
            .init(status: 200, body: #"{"issuer":"https://id.example/realms/refresh-test","authorization_endpoint":"https://id.example/auth","token_endpoint":"https://id.example/token","userinfo_endpoint":"https://id.example/userinfo","jwks_uri":"https://id.example/jwks"}"#),
            .init(status: 200, body: #"{"access_token":"new-access-token","token_type":"Bearer","expires_in":300,"refresh_token":"new-refresh-token"}"#),
        ])
        defer { session.invalidateAndCancel() }
        let client = IdenplaneClient(config: config, urlSession: session)

        let first = Task { try await client.refreshToken() }
        let second = Task { try await client.refreshToken() }
        try await first.value
        try await second.value

        XCTAssertEqual(DpopURLProtocol.exchanges.requests().filter { $0.httpMethod == "POST" }.count, 1)
        XCTAssertEqual(storage.refreshToken, "new-refresh-token")
    }

    @MainActor
    func testSignsES256ProofWithPublicJWKAndFreshID() async throws {
        let key = P256.Signing.PrivateKey()
        let signer = DpopSigner { .software(key) }
        let token = "Kz~8mXK1EalYznwH-LC-1fBAo.4Ljp~zsPE_NeO.gxU"
        let url = URL(string: "\(userinfoURL)?query=value#fragment")!
        let first = try verified(signer.proof(method: "get", url: url, accessToken: token, nonce: "api-1"))
        let reloaded = DpopSigner { .software(key) }
        let second = try verified(reloaded.proof(method: "GET", url: userinfoURL))

        XCTAssertEqual(first.claims["htm"] as? String, "GET")
        XCTAssertEqual(first.claims["htu"] as? String, userinfoURL.absoluteString)
        XCTAssertEqual(first.claims["ath"] as? String, "fUHyO2r2Z3DZ53EsNrWBb0xWXoaNy59IiKCAqksmQEo")
        XCTAssertEqual(first.claims["nonce"] as? String, "api-1")
        XCTAssertLessThan(abs(try XCTUnwrap(first.claims["iat"] as? TimeInterval) - Date().timeIntervalSince1970), 5)
        XCTAssertNil(second.claims["ath"])
        XCTAssertNotEqual(first.claims["jti"] as? String, second.claims["jti"] as? String)
        XCTAssertEqual(first.jkt, second.jkt)
        XCTAssertEqual(try signer.thumbprint(), first.jkt)
    }

    @MainActor
    func testTokenGrantsUseSameKeyAndRetryWithFreshProof() async throws {
        let session = testSession([
            .init(status: 400, headers: ["DPoP-Nonce": "as-1"], body: #"{"error":"use_dpop_nonce"}"#),
            .init(status: 200, headers: ["DPoP-Nonce": "as-2"]),
            .init(status: 200),
        ])
        defer { session.invalidateAndCancel() }
        let config = config(dpop: true)
        let key = P256.Signing.PrivateKey()
        let client = IdenplaneClient(config: config, urlSession: session) { .software(key) }
        let authorization = try AuthorizationRequest.url(
            authorizationEndpoint: "https://id.example/authorize",
            config: config,
            state: "state",
            codeChallenge: "challenge",
            dpopJkt: DpopSigner { .software(key) }.thumbprint()
        )

        _ = try await client.postToken(to: tokenURL.absoluteString, form: ["grant_type": "authorization_code"])
        _ = try await client.postToken(to: tokenURL.absoluteString, form: ["grant_type": "refresh_token"])

        let requests = DpopURLProtocol.exchanges.requests()
        XCTAssertEqual(requests.count, 3)
        let proofs = try requests.map { request -> Verified in
            XCTAssertEqual(request.httpMethod, "POST")
            return try verified(XCTUnwrap(request.value(forHTTPHeaderField: "DPoP")))
        }
        XCTAssertNil(proofs[0].claims["ath"])
        XCTAssertNil(proofs[0].claims["nonce"])
        XCTAssertEqual(proofs[0].claims["htu"] as? String, tokenURL.absoluteString)
        XCTAssertEqual(proofs[0].claims["htm"] as? String, "POST")
        XCTAssertEqual(proofs[1].claims["nonce"] as? String, "as-1")
        XCTAssertEqual(proofs[2].claims["nonce"] as? String, "as-2")
        XCTAssertEqual(Set(proofs.compactMap { $0.claims["jti"] as? String }).count, 3)
        let jkt = URLComponents(url: authorization, resolvingAgainstBaseURL: false)?
            .queryItems?.first { $0.name == "dpop_jkt" }?.value
        XCTAssertTrue(proofs.allSatisfy { $0.jkt == jkt })

        let apiProof = try verified(XCTUnwrap(client.createDpopProof(
            method: "GET", url: userinfoURL, accessToken: "access", nonce: "api-1"
        )))
        XCTAssertEqual(apiProof.jkt, jkt)
        XCTAssertEqual(apiProof.claims["nonce"] as? String, "api-1")
    }

    @MainActor
    func testResourceNonceIsSeparateAndUsedOnRetry() async throws {
        let session = testSession([
            .init(status: 200, headers: ["DPoP-Nonce": "as-1"]),
            .init(status: 401, headers: [
                "WWW-Authenticate": #"DPoP error="use_dpop_nonce""#,
                "DPoP-Nonce": "rs-1",
            ]),
            .init(status: 200),
        ])
        defer { session.invalidateAndCancel() }
        let signer = DpopSigner { .software(P256.Signing.PrivateKey()) }

        _ = try await signer.send(URLRequest(url: tokenURL), using: session)
        _ = try await signer.send(URLRequest(url: userinfoURL), using: session, accessToken: "access")

        let requests = Array(DpopURLProtocol.exchanges.requests().dropFirst())
        XCTAssertEqual(requests.count, 2)
        let proofs = try requests.map { request -> Verified in
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "DPoP access")
            return try verified(XCTUnwrap(request.value(forHTTPHeaderField: "DPoP")))
        }
        XCTAssertNil(proofs[0].claims["nonce"])
        XCTAssertEqual(proofs[1].claims["nonce"] as? String, "rs-1")
        XCTAssertEqual(proofs[1].claims["ath"] as? String, PKCEHelper.generateCodeChallenge(from: "access"))
        XCTAssertNotEqual(proofs[0].claims["jti"] as? String, proofs[1].claims["jti"] as? String)
    }

    @MainActor
    func testOtherErrorsAndSecondNonceChallengeAreReturned() async throws {
        let session = testSession([
            .init(status: 400, headers: ["DPoP-Nonce": "unused"], body: #"{"error":"invalid_grant"}"#),
            .init(status: 400, headers: ["DPoP-Nonce": "as-1"], body: #"{"error":"use_dpop_nonce"}"#),
            .init(status: 400, headers: ["DPoP-Nonce": "as-2"], body: #"{"error":"use_dpop_nonce"}"#),
        ])
        defer { session.invalidateAndCancel() }
        let signer = DpopSigner { .software(P256.Signing.PrivateKey()) }

        let (_, first) = try await signer.send(URLRequest(url: tokenURL), using: session)
        XCTAssertEqual((first as? HTTPURLResponse)?.statusCode, 400)
        XCTAssertEqual(DpopURLProtocol.exchanges.requests().count, 1)
        let (_, second) = try await signer.send(URLRequest(url: tokenURL), using: session)
        XCTAssertEqual((second as? HTTPURLResponse)?.statusCode, 400)
        XCTAssertEqual(DpopURLProtocol.exchanges.requests().count, 3)
    }

    @MainActor
    func testDefaultConfigSendsNoProofAndNeverLoadsAKey() async throws {
        let session = testSession([.init(status: 200)])
        defer { session.invalidateAndCancel() }
        let config = AuthConfig(serverUrl: tokenURL, realm: "acme", clientId: "mobile",
                                redirectUri: "test.app://callback")
        let client = IdenplaneClient(config: config, urlSession: session) {
            XCTFail("DPoP disabled")
            return .software(P256.Signing.PrivateKey())
        }

        _ = try await client.postToken(to: tokenURL.absoluteString, form: ["grant_type": "refresh_token"])
        XCTAssertNil(DpopURLProtocol.exchanges.requests().first?.value(forHTTPHeaderField: "DPoP"))
        XCTAssertNil(try client.createDpopProof(method: "GET", url: userinfoURL, accessToken: "access"))
    }

    #if os(iOS)
    @MainActor
    func testKeychainReloadsSameSigningKey() async throws {
        let config = config(dpop: true)
        let first = DpopSigner { try KeychainDpopKeyStore.loadOrCreate(config: config) }
        let reloaded = DpopSigner { try KeychainDpopKeyStore.loadOrCreate(config: config) }

        XCTAssertEqual(try first.thumbprint(), try reloaded.thumbprint())
        _ = try verified(reloaded.proof(method: "POST", url: tokenURL))
    }
    #endif

    private func config(dpop: Bool) -> AuthConfig {
        AuthConfig(serverUrl: URL(string: "https://id.example")!, realm: "acme", clientId: "dpop-tests",
                   redirectUri: "test.app://callback", autoRefresh: false, dpop: dpop)
    }

    private func testSession(_ replies: [DpopURLProtocol.Reply]) -> URLSession {
        DpopURLProtocol.exchanges.configure(replies)
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DpopURLProtocol.self]
        return URLSession(configuration: config)
    }

    private struct Verified {
        let claims: [String: Any]
        let jkt: String
    }

    private func verified(_ proof: String) throws -> Verified {
        let parts = proof.split(separator: ".").map(String.init)
        guard parts.count == 3 else { throw URLError(.cannotDecodeContentData) }
        let header = try XCTUnwrap(JSONSerialization.jsonObject(with: decode(parts[0])) as? [String: Any])
        let claims = try XCTUnwrap(JSONSerialization.jsonObject(with: decode(parts[1])) as? [String: Any])
        let jwk = try XCTUnwrap(header["jwk"] as? [String: String])
        XCTAssertEqual(header["typ"] as? String, "dpop+jwt")
        XCTAssertEqual(header["alg"] as? String, "ES256")
        XCTAssertEqual(Set(jwk.keys), ["crv", "kty", "x", "y"])
        XCTAssertEqual(jwk["crv"], "P-256")
        XCTAssertEqual(jwk["kty"], "EC")

        let x = try decode(XCTUnwrap(jwk["x"]))
        let y = try decode(XCTUnwrap(jwk["y"]))
        let publicKey = try P256.Signing.PublicKey(x963Representation: Data([4]) + x + y)
        let signature = try P256.Signing.ECDSASignature(rawRepresentation: decode(parts[2]))
        XCTAssertTrue(publicKey.isValidSignature(signature, for: Data("\(parts[0]).\(parts[1])".utf8)))
        let canonical = try JSONSerialization.data(withJSONObject: jwk, options: .sortedKeys)
        return Verified(claims: claims, jkt: PKCEHelper.generateCodeChallenge(
            from: String(decoding: canonical, as: UTF8.self)
        ))
    }

    private func decode(_ value: String) throws -> Data {
        let base64 = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        let padding = String(repeating: "=", count: (4 - base64.count % 4) % 4)
        return try XCTUnwrap(Data(base64Encoded: base64 + padding))
    }
}

private final class DpopURLProtocol: URLProtocol {
    struct Reply {
        let status: Int
        var headers: [String: String] = [:]
        var body: String = "{}"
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

    override class func canInit(with request: URLRequest) -> Bool { true }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let reply = Self.exchanges.next(request), let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: reply.status,
                                             httpVersion: "HTTP/1.1", headerFields: reply.headers) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(reply.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
