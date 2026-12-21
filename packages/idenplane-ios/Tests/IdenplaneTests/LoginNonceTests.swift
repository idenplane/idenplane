import Foundation
import XCTest
@testable import Idenplane

final class LoginNonceTests: XCTestCase {
    private let config = AuthConfig(
        serverUrl: URL(string: "https://id.example")!, realm: "nonce-test", clientId: UUID().uuidString,
        redirectUri: "test.app://callback", autoRefresh: false
    )
    private lazy var storage = TokenStorage(realm: config.realm, clientId: config.clientId)

    override func tearDown() {
        storage.clear()
        super.tearDown()
    }

    @MainActor
    func testEachLoginSendsAndStoresAFreshNonce() async throws {
        let client = makeClient()
        let first = try await beginLogin(client)
        let second = try await beginLogin(client)
        XCTAssertNotEqual(first.nonce, second.nonce)
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        for nonce in [first.nonce, second.nonce] {
            XCTAssertGreaterThanOrEqual(nonce.count, 22)
            XCTAssertTrue(nonce.unicodeScalars.allSatisfy { allowed.contains($0) })
        }
    }

    @MainActor
    func testMatchingNonceAcceptedByNewClientAfterRedirect() async throws {
        let login = try await beginLogin(makeClient())
        let idToken = try jwt(["nonce": login.nonce])
        let restored = makeClient([try tokenReply(idToken)])
        try await restored.handleRedirectURL(login.callback)

        XCTAssertEqual(storage.accessToken, "access")
        XCTAssertEqual(storage.refreshToken, "refresh")
        XCTAssertEqual(storage.idToken, idToken)
        assertPendingLoginCleared()
    }

    @MainActor
    func testMissingOrWrongNonceAndMalformedIDTokenRejected() async throws {
        let previous = try await beginLogin(makeClient())
        for idToken in [try jwt([:]), try jwt(["nonce": previous.nonce]), "not-a-jwt"] {
            let client = makeClient([try tokenReply(idToken)])
            let login = try await beginLogin(client)
            try await assertNonceMismatch(client, callback: login.callback)
        }
    }

    @MainActor
    func testMissingStoredAndReturnedNoncesDoNotMatch() async throws {
        let client = makeClient([try tokenReply(jwt([:]))])
        let login = try await beginLogin(client)
        storage.authNonce = nil
        try await assertNonceMismatch(client, callback: login.callback)
    }

    @MainActor
    func testEmptyPayloadCannotShiftALaterSegmentIntoItsPlace() async throws {
        let login = try await beginLogin(makeClient())
        let payload = try JSONEncoder().encode(["nonce": login.nonce]).base64URLEncodedString()
        let client = makeClient([try tokenReply("e30..\(payload).signature")])
        try await assertNonceMismatch(client, callback: login.callback)
    }

    @MainActor
    func testExchangeCannotConsumeANewerLogin() async throws {
        let login = try await beginLogin(makeClient())
        var reply = try tokenReply(jwt(["nonce": login.nonce]))
        reply.beforeResponse = { [storage] in
            storage.pkceVerifier = "new-verifier"
            storage.authState = "new-state"
            storage.authNonce = "new-nonce"
        }
        let client = makeClient([reply])
        do {
            try await client.handleRedirectURL(login.callback)
            XCTFail("Accepted a callback after another login started")
        } catch IdenplaneError.stateMismatch {}

        XCTAssertNil(storage.accessToken)
        XCTAssertNil(storage.refreshToken)
        XCTAssertNil(storage.idToken)
        XCTAssertEqual(storage.pkceVerifier, "new-verifier")
        XCTAssertEqual(storage.authState, "new-state")
        XCTAssertEqual(storage.authNonce, "new-nonce")
    }

    @MainActor
    func testCodeExchangeWithoutIDTokenSucceeds() async throws {
        let client = makeClient([try tokenReply(nil)])
        let login = try await beginLogin(client)
        try await client.handleRedirectURL(login.callback)

        XCTAssertEqual(storage.accessToken, "access")
        XCTAssertEqual(storage.refreshToken, "refresh")
        XCTAssertNil(storage.idToken)
        assertPendingLoginCleared()
    }

    @MainActor
    func testRefreshIgnoresNonceAndPreservesPendingLogin() async throws {
        for idToken in [try jwt([:]), try jwt(["nonce": "previous-login"])] {
            let client = makeClient([try tokenReply(idToken)])
            let login = try await beginLogin(client)
            storage.refreshToken = "old-refresh"
            try await client.refreshToken()

            XCTAssertEqual(storage.idToken, idToken)
            XCTAssertEqual(storage.refreshToken, "refresh")
            XCTAssertEqual(storage.authNonce, login.nonce)
        }
    }

    @MainActor
    private func makeClient(_ replies: [TestURLProtocol.Reply] = []) -> IdenplaneClient {
        let discovery = TestURLProtocol.Reply(status: 200, body: """
            {"issuer":"https://id.example/realms/nonce-test","authorization_endpoint":"https://id.example/auth",
             "token_endpoint":"https://id.example/token","userinfo_endpoint":"https://id.example/userinfo",
             "jwks_uri":"https://id.example/jwks"}
            """)
        let session = TestURLProtocol.session([discovery] + replies)
        addTeardownBlock { session.invalidateAndCancel() }
        return IdenplaneClient(config: config, urlSession: session)
    }

    @MainActor
    private func beginLogin(_ client: IdenplaneClient) async throws -> (callback: URL, nonce: String) {
        let url = try await client.authorizationURL()
        let items = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        let state = try XCTUnwrap(items.first { $0.name == "state" }?.value)
        let nonce = try XCTUnwrap(items.first { $0.name == "nonce" }?.value)
        XCTAssertNotEqual(nonce, state)
        XCTAssertEqual(storage.authNonce, nonce)
        let callback = try XCTUnwrap(URL(string: "\(config.redirectUri)?code=code&state=\(state)"))
        return (callback, nonce)
    }

    @MainActor
    private func assertNonceMismatch(_ client: IdenplaneClient, callback: URL) async throws {
        do {
            try await client.handleRedirectURL(callback)
            XCTFail("Accepted an ID token without a matching nonce")
        } catch IdenplaneError.callbackError(let message) {
            XCTAssertEqual(message, "ID token nonce mismatch")
        }
        XCTAssertNil(storage.accessToken)
        XCTAssertNil(storage.refreshToken)
        XCTAssertNil(storage.idToken)
        assertPendingLoginCleared()
    }

    private func assertPendingLoginCleared() {
        XCTAssertNil(storage.pkceVerifier)
        XCTAssertNil(storage.authState)
        XCTAssertNil(storage.authNonce)
    }

    private func jwt(_ claims: [String: String]) throws -> String {
        let payload = try JSONEncoder().encode(claims).base64URLEncodedString()
        return "e30.\(payload).signature"
    }

    private func tokenReply(_ idToken: String?) throws -> TestURLProtocol.Reply {
        let tokens = TokenResponse(accessToken: "access", tokenType: "Bearer", expiresIn: 300,
                                   refreshToken: "refresh", idToken: idToken, scope: nil)
        let body = String(decoding: try JSONEncoder().encode(tokens), as: UTF8.self)
        return .init(status: 200, body: body)
    }
}
