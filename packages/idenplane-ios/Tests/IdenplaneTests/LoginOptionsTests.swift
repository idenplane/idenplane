import XCTest
@testable import Idenplane

final class LoginOptionsTests: XCTestCase {

    private let endpoint = "https://auth.example.com/realms/test/protocol/openid-connect/auth"
    private let config = AuthConfig(
        serverUrl: URL(string: "https://auth.example.com")!,
        realm: "test",
        clientId: "test-client",
        redirectUri: "com.example.app://callback"
    )

    private func query(_ url: URL) -> [String: [String]] {
        var result: [String: [String]] = [:]
        for item in URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? [] {
            result[item.name, default: []].append(item.value ?? "")
        }
        return result
    }

    func testOnlyFixedParametersByDefault() throws {
        let url = try AuthorizationRequest.url(
            authorizationEndpoint: endpoint, config: config, state: "the-state",
            nonce: "the-nonce", codeChallenge: "the-challenge"
        )
        let params = query(url)
        XCTAssertEqual(
            Set(params.keys),
            ["response_type", "client_id", "redirect_uri", "scope", "state", "nonce", "code_challenge", "code_challenge_method"]
        )
        XCTAssertEqual(params["scope"], ["openid profile email"])
        XCTAssertEqual(params["nonce"], ["the-nonce"])
        XCTAssertEqual(params["code_challenge_method"], ["S256"])
    }

    func testAddsTheLoginOptions() throws {
        let url = try AuthorizationRequest.url(
            authorizationEndpoint: endpoint, config: config, state: "s", nonce: "n", codeChallenge: "c",
            options: LoginOptions(
                uiLocales: ["ar", "en"],
                loginHint: "alice+1@example.com",
                prompt: "login",
                acrValues: ["mfa", "phr"],
                idpHint: "google",
                extraParams: ["max_age": "300", "ui_locales": "de"]
            )
        )
        let params = query(url)
        XCTAssertEqual(params["ui_locales"], ["ar en"], "named options win over extraParams")
        XCTAssertEqual(params["login_hint"], ["alice+1@example.com"])
        XCTAssertTrue(url.absoluteString.contains("login_hint=alice%2B1@example.com"))
        XCTAssertEqual(params["prompt"], ["login"])
        XCTAssertEqual(params["acr_values"], ["mfa phr"])
        XCTAssertEqual(params["kc_idp_hint"], ["google"])
        XCTAssertEqual(params["max_age"], ["300"])
    }

    func testConfiguredUiLocalesUnlessTheLoginOverridesThem() throws {
        let withLocale = AuthConfig(
            serverUrl: URL(string: "https://auth.example.com")!,
            realm: "test",
            clientId: "test-client",
            redirectUri: "com.example.app://callback",
            uiLocales: ["fr"]
        )
        let byConfig = try AuthorizationRequest.url(
            authorizationEndpoint: endpoint, config: withLocale, state: "s", nonce: "n", codeChallenge: "c"
        )
        XCTAssertEqual(query(byConfig)["ui_locales"], ["fr"])
        let byLogin = try AuthorizationRequest.url(
            authorizationEndpoint: endpoint, config: withLocale, state: "s", nonce: "n", codeChallenge: "c",
            options: LoginOptions(uiLocales: ["ar"])
        )
        XCTAssertEqual(query(byLogin)["ui_locales"], ["ar"])
    }

    func testRefusesEveryProtectedParameter() {
        XCTAssertTrue(LoginOptions.protectedParameters.contains("nonce"))
        for key in LoginOptions.protectedParameters {
            XCTAssertThrowsError(
                try AuthorizationRequest.url(
                    authorizationEndpoint: endpoint, config: config, state: "s", nonce: "n", codeChallenge: "c",
                    options: LoginOptions(extraParams: [key: "attacker"])
                )
            ) { error in
                XCTAssertEqual(error as? InvalidLoginOptionError, InvalidLoginOptionError(parameter: key))
                XCTAssertTrue(error.localizedDescription.contains("extraParams cannot set \"\(key)\""))
            }
        }
    }
}
