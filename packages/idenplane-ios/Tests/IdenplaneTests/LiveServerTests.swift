import Foundation
import Security
import XCTest
@testable import Idenplane

final class LiveServerTests: XCTestCase {
    @MainActor
    func testHostedPKCELoginRefreshAndLogout() async throws {
        try await checkSession(dpop: false)
    }

    @MainActor
    func testDPoPLoginAndRefreshWithServerNonce() async throws {
        try await checkSession(dpop: true)
    }

    @MainActor
    private func checkSession(dpop: Bool) async throws {
        let login = try await authorize(dpop: dpop)
        try await login.client.handleRedirectURL(login.callback)
        let initial = try await login.checkTokensAndUser()
        XCTAssertEqual(try XCTUnwrap(initial.idClaims.nonce), login.nonce)

        // A new client must recover the refresh token and, for DPoP, the same
        // signing key and handle a fresh DPoP challenge at the token endpoint.
        let restored = IdenplaneClient(config: login.config, urlSession: login.server.session)
        XCTAssertTrue(restored.getAccessToken() == initial.access)
        try await restored.refreshToken()
        let rotated = try await login.checkTokensAndUser()
        XCTAssertTrue(rotated.access != initial.access, "Expected a new access token")
        XCTAssertTrue(rotated.refresh != initial.refresh, "Expected refresh token rotation")
        XCTAssertTrue(rotated.id != initial.id, "Expected a new ID token")
        XCTAssertEqual(rotated.idClaims.sid, initial.idClaims.sid)

        // logout() is best effort. Check the server session independently of local storage.
        let before = try await login.oauthSessions()
        XCTAssertEqual(before, [initial.idClaims.sid])
        await restored.logout()
        XCTAssertFalse(restored.isAuthenticated)
        login.assertSignedOut()
        let after = try await login.oauthSessions()
        XCTAssertTrue(after.isEmpty)
        do {
            _ = try await restored.getUserInfo()
            XCTFail("UserInfo succeeded after logout")
        } catch IdenplaneError.notAuthenticated {}
        do {
            try await restored.refreshToken()
            XCTFail("Refresh succeeded after logout")
        } catch IdenplaneError.noRefreshToken {}
    }

    @MainActor
    func testWrongStateLeavesTheRealCodeUsable() async throws {
        let login = try await authorize()
        var wrong = try XCTUnwrap(URLComponents(url: login.callback, resolvingAgainstBaseURL: false))
        wrong.queryItems = wrong.queryItems?.map {
            $0.name == "state" ? URLQueryItem(name: "state", value: "wrong-state") : $0
        }
        let callback = try XCTUnwrap(wrong.url)
        do {
            try await login.client.handleRedirectURL(callback)
            XCTFail("A callback with the wrong state was accepted")
        } catch IdenplaneError.stateMismatch {}
        login.assertSignedOut()

        try await login.client.handleRedirectURL(login.callback)
        XCTAssertTrue(login.client.isAuthenticated)
        await login.client.logout()
    }

    @MainActor
    func testOAuthErrorCallbackReportsTheServerDescription() async throws {
        // With no SSO session, prompt=none redirects straight back with login_required.
        let login = try await authorize(prompt: "none")
        let response = try parameters(login.callback)
        XCTAssertEqual(response["error"], "login_required")
        XCTAssertTrue(response["code"] == nil)
        do {
            try await login.client.handleRedirectURL(login.callback)
            XCTFail("An OAuth error callback was accepted")
        } catch IdenplaneError.callbackError(let description) {
            XCTAssertEqual(description, "User is not authenticated")
        }
        login.assertSignedOut()
        login.assertPendingLoginCleared()
    }

    @MainActor
    private func authorize(dpop: Bool = false, prompt: String? = nil) async throws -> Login {
        let server = try LiveServer()
        addTeardownBlock { server.session.invalidateAndCancel() }
        let realm = "ios-live-" + UUID().uuidString.lowercased()
        let config = AuthConfig(
            serverUrl: server.baseURL, realm: realm, clientId: "app-" + realm,
            redirectUri: "https://app.example.test/callback", autoRefresh: false, dpop: dpop
        )
        let issuer = server.baseURL.appendingPathComponent("realms/\(realm)")
        let username = "user-" + realm
        let password = "Test-42!" + UUID().uuidString
        let storage = TokenStorage(realm: realm, clientId: config.clientId)

        try await server.admin("POST", "", ["name": realm, "dpopNonceRequired": dpop])
        addTeardownBlock {
            _ = try await server.admin("DELETE", "/\(realm)")
        }
        addTeardownBlock {
            storage.clear()
            // The SDK deliberately keeps its device key across logouts.
            if dpop {
                let query = try KeychainDpopKeyStore.query(for: config)
                let status = SecItemDelete(query as CFDictionary)
                XCTAssertTrue(status == errSecSuccess || status == errSecItemNotFound, "Key cleanup failed (\(status))")
            }
        }
        try await server.admin("POST", "/\(realm)/clients", [
            "clientId": config.clientId,
            "clientType": "PUBLIC",
            "grantTypes": ["authorization_code", "refresh_token"],
            "redirectUris": [config.redirectUri],
            "requireDpopBoundTokens": dpop,
        ])
        let data = try await server.admin("POST", "/\(realm)/users", [
            "username": username, "password": password,
            "email": username + "@example.com", "emailVerified": true,
            "firstName": "Zoë", "lastName": "Rivera",
        ])
        struct CreatedUser: Decodable { let id: String }
        let user = try JSONDecoder().decode(CreatedUser.self, from: data)
        XCTAssertFalse(user.id.isEmpty)

        let client = IdenplaneClient(config: config, urlSession: server.session)
        XCTAssertFalse(client.isAuthenticated)
        let authorization = try await client.authorizationURL(options: LoginOptions(prompt: prompt))
        try server.checkEndpoint(authorization, expected: issuer.absoluteString + "/protocol/openid-connect/auth")
        let request = try parameters(authorization)
        try checkAuthorization(request, config: config, storage: storage, prompt: prompt)
        let nonce = try XCTUnwrap(request["nonce"])
        XCTAssertFalse(nonce.isEmpty)
        XCTAssertEqual(storage.authNonce, nonce, "Could not read pending nonce from Keychain")

        let callback: URL
        if prompt == "none" {
            callback = try await server.redirect(URLRequest(url: authorization), to: config.redirectUri)
        } else {
            callback = try await server.signIn(
                at: authorization, issuer: issuer, redirectURI: config.redirectUri, username: username, password: password
            )
        }
        let response = try parameters(callback)
        XCTAssertEqual(response["state"], request["state"])
        if prompt != "none" {
            XCTAssertNil(response["error"])
            XCTAssertFalse(try XCTUnwrap(response["code"]).isEmpty)
        }
        return Login(
            server: server, config: config, client: client, storage: storage,
            issuer: issuer, username: username, userID: user.id,
            nonce: nonce, jkt: request["dpop_jkt"], callback: callback
        )
    }

    private func checkAuthorization(
        _ request: [String: String], config: AuthConfig, storage: TokenStorage, prompt: String?
    ) throws {
        XCTAssertEqual(request["client_id"], config.clientId)
        XCTAssertEqual(request["redirect_uri"], config.redirectUri)
        XCTAssertEqual(request["response_type"], "code")
        XCTAssertEqual(request["scope"], "openid profile email")
        XCTAssertEqual(request["prompt"], prompt)
        XCTAssertEqual(request["code_challenge_method"], "S256")
        XCTAssertTrue(request["code_verifier"] == nil)
        let state = try XCTUnwrap(request["state"])
        XCTAssertFalse(state.isEmpty)
        XCTAssertEqual(storage.authState, state, "Could not read pending state from Keychain")
        let verifier = try XCTUnwrap(storage.pkceVerifier, "Could not read the PKCE verifier from Keychain")
        XCTAssertEqual(request["code_challenge"], PKCEHelper.generateCodeChallenge(from: verifier))
        if config.dpop {
            XCTAssertEqual(try XCTUnwrap(request["dpop_jkt"]).count, 43)
        } else {
            XCTAssertNil(request["dpop_jkt"])
        }
    }

    private func parameters(_ url: URL) throws -> [String: String] {
        let items = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        var values: [String: String] = [:]
        for item in items {
            XCTAssertTrue(values[item.name] == nil, "Repeated parameter \(item.name)")
            values[item.name] = item.value ?? ""
        }
        return values
    }
}

@MainActor
private struct Login {
    let server: LiveServer
    let config: AuthConfig
    let client: IdenplaneClient
    let storage: TokenStorage
    let issuer: URL
    let username: String
    let userID: String
    let nonce: String
    let jkt: String?
    let callback: URL

    func checkTokensAndUser() async throws -> (access: String, refresh: String, id: String, idClaims: Claims) {
        XCTAssertTrue(client.isAuthenticated)
        assertPendingLoginCleared()
        let access = try XCTUnwrap(client.getAccessToken())
        // The client exposes UserInfo and the access token. Inspect the other
        // two tokens where the SDK saved them, without seeding any Keychain data.
        let refresh = try XCTUnwrap(storage.refreshToken)
        let id = try XCTUnwrap(storage.idToken)
        XCTAssertFalse(refresh.isEmpty)
        let accessClaims = try Claims.decode(access)
        let idClaims = try Claims.decode(id)
        XCTAssertEqual(idClaims.typ, "ID")
        XCTAssertEqual(idClaims.iss, issuer.absoluteString)
        XCTAssertEqual(idClaims.aud, config.clientId)
        XCTAssertEqual(idClaims.sub, userID)
        XCTAssertEqual(idClaims.email, username + "@example.com")
        XCTAssertFalse(idClaims.sid.isEmpty)
        XCTAssertEqual(accessClaims.iss, idClaims.iss)
        XCTAssertEqual(accessClaims.aud, config.clientId)
        XCTAssertEqual(accessClaims.sid, idClaims.sid)
        XCTAssertEqual(accessClaims.sub, userID)
        XCTAssertEqual(accessClaims.cnf?["jkt"], jkt)

        let user = try await client.getUserInfo()
        XCTAssertEqual(user.sub, userID)
        XCTAssertEqual(user.preferredUsername, username)
        XCTAssertEqual(user.email, idClaims.email)
        XCTAssertEqual(user.emailVerified, true)
        XCTAssertEqual(user.givenName, "Zoë")
        XCTAssertEqual(user.familyName, "Rivera")
        return (access, refresh, id, idClaims)
    }

    func assertPendingLoginCleared() {
        XCTAssertTrue(storage.pkceVerifier == nil)
        XCTAssertNil(storage.authState)
        XCTAssertNil(storage.authNonce)
    }

    func assertSignedOut() {
        XCTAssertFalse(client.isAuthenticated)
        XCTAssertTrue(client.getAccessToken() == nil)
        XCTAssertTrue(storage.accessToken == nil)
        XCTAssertTrue(storage.refreshToken == nil)
        XCTAssertTrue(storage.idToken == nil)
    }

    func oauthSessions() async throws -> [String] {
        struct Session: Decodable {
            let id, type: String
        }
        let data = try await server.admin("GET", "/\(config.realm)/users/\(userID)/sessions")
        let sessions = try JSONDecoder().decode([Session].self, from: data)
        return sessions.filter { $0.type == "oauth" }.map(\.id)
    }
}

private struct Claims: Decodable {
    let iss, aud, sub, typ, sid: String
    let email, nonce: String?
    let cnf: [String: String]?

    static func decode(_ token: String) throws -> Claims {
        let parts = token.split(separator: ".")
        guard parts.count == 3 else { throw IdenplaneError.tokenParseError }
        var payload = String(parts[1]).replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while payload.count % 4 != 0 { payload += "=" }
        let data = try XCTUnwrap(Data(base64Encoded: payload))
        return try JSONDecoder().decode(Claims.self, from: data)
    }
}
