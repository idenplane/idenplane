import Foundation

// MARK: - LoginOptions

/// Optional parameters of the authorization request, for `IdenplaneClient.login(options:)`.
/// Each is sent only when set.
///
/// ```swift
/// // Open the login page in the app's language
/// try await client.login(options: LoginOptions(uiLocales: Locale.preferredLanguages))
/// ```
public struct LoginOptions: Sendable, Equatable {
    /// Language(s) of the login page, sent as space-separated `ui_locales`
    /// (most preferred first), e.g. `["fr-CA", "fr"]`.
    public var uiLocales: [String]?
    /// Prefills the username or email (`login_hint`).
    public var loginHint: String?
    /// `prompt`: `"login"`, `"consent"`, `"select_account"` or `"none"`.
    public var prompt: String?
    /// Requested authentication context classes (`acr_values`).
    public var acrValues: [String]?
    /// Alias of an identity provider to go to directly (`kc_idp_hint`).
    public var idpHint: String?
    /// Any other authorization request parameter. The named options win over an entry of the
    /// same name. The parameters in `protectedParameters` are refused: `login(options:)` throws
    /// `InvalidLoginOptionError`.
    public var extraParams: [String: String]

    public init(
        uiLocales: [String]? = nil,
        loginHint: String? = nil,
        prompt: String? = nil,
        acrValues: [String]? = nil,
        idpHint: String? = nil,
        extraParams: [String: String] = [:]
    ) {
        self.uiLocales = uiLocales
        self.loginHint = loginHint
        self.prompt = prompt
        self.acrValues = acrValues
        self.idpHint = idpHint
        self.extraParams = extraParams
    }

    /// Authorization request parameters the SDK sets itself; `extraParams` cannot set them.
    public static let protectedParameters: Set<String> = [
        "client_id", "redirect_uri", "response_type", "state", "nonce",
        "code_challenge", "code_challenge_method", "scope",
    ]
}

/// Thrown by `IdenplaneClient.login(options:)` when `LoginOptions.extraParams` tries to set a
/// parameter the SDK sets itself (see `LoginOptions.protectedParameters`).
public struct InvalidLoginOptionError: LocalizedError, Sendable, Equatable {
    /// The refused parameter name.
    public let parameter: String

    public var errorDescription: String? {
        "extraParams cannot set \"\(parameter)\"; the SDK sets it itself"
            + (parameter == "scope" ? " (use AuthConfig.scopes instead)." : ".")
    }
}

// MARK: - Authorization request

enum AuthorizationRequest {

    /// Throws `InvalidLoginOptionError` for a protected `extraParams` key.
    static func validate(_ options: LoginOptions) throws {
        if let key = options.extraParams.keys.sorted().first(where: { LoginOptions.protectedParameters.contains($0) }) {
            throw InvalidLoginOptionError(parameter: key)
        }
    }

    /// The authorization request URL of `IdenplaneClient.login(options:)`: the fixed PKCE
    /// parameters, then `extraParams` (sorted), with the named options winning over them.
    static func url(
        authorizationEndpoint: String,
        config: AuthConfig,
        state: String,
        nonce: String,
        codeChallenge: String,
        options: LoginOptions = LoginOptions(),
        dpopJkt: String? = nil
    ) throws -> URL {
        try validate(options)
        guard var components = URLComponents(string: authorizationEndpoint) else {
            throw IdenplaneError.serverError("Invalid authorization endpoint URL: \(authorizationEndpoint)")
        }

        var optional = options.extraParams
        func setNamed(_ name: String, _ value: String?) {
            if let value, !value.trimmingCharacters(in: .whitespaces).isEmpty {
                optional[name] = value
            }
        }
        let uiLocales = options.uiLocales ?? config.uiLocales
        setNamed("ui_locales", uiLocales.filter { !$0.isEmpty }.joined(separator: " "))
        setNamed("login_hint", options.loginHint)
        setNamed("prompt", options.prompt)
        setNamed("acr_values", options.acrValues?.filter { !$0.isEmpty }.joined(separator: " "))
        setNamed("kc_idp_hint", options.idpHint)
        setNamed("dpop_jkt", dpopJkt)

        var items = [
            URLQueryItem(name: "response_type",           value: "code"),
            URLQueryItem(name: "client_id",               value: config.clientId),
            URLQueryItem(name: "redirect_uri",            value: config.redirectUri),
            URLQueryItem(name: "scope",                   value: config.scopes.joined(separator: " ")),
            URLQueryItem(name: "state",                   value: state),
            URLQueryItem(name: "nonce",                   value: nonce),
            URLQueryItem(name: "code_challenge",          value: codeChallenge),
            URLQueryItem(name: "code_challenge_method",   value: "S256"),
        ]
        for name in optional.keys.sorted() where !LoginOptions.protectedParameters.contains(name) {
            items.append(URLQueryItem(name: name, value: optional[name]))
        }
        components.queryItems = items
        // URLComponents leaves "+" as is, which servers read as a space ("alice+1@example.com").
        components.percentEncodedQuery = components.percentEncodedQuery?
            .replacingOccurrences(of: "+", with: "%2B")

        guard let url = components.url else {
            throw IdenplaneError.invalidRedirectURI(config.redirectUri)
        }
        return url
    }
}
