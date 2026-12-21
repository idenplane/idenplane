# Idenplane iOS SDK

Native Swift SDK for the [Idenplane](https://github.com/idenplane/idenplane) Identity and Access Management server.

Implements the **OAuth 2.0 Authorization Code flow with PKCE** (RFC 7636) using `ASWebAuthenticationSession`. Tokens are stored securely in the iOS Keychain and optional Face ID / Touch ID gating is built in.

## Requirements

| Requirement | Version |
|-------------|---------|
| Swift       | 5.9+    |
| iOS         | 15.0+   |
| macOS       | 12.0+   |
| Xcode       | 15.0+   |

## Installation

### Swift Package Manager

Add the package to your `Package.swift` dependencies:

```swift
dependencies: [
    .package(
        url: "https://github.com/idenplane/idenplane",
        from: "1.0.0"
    )
]
```

Swift Package Manager uses the manifest at the repository root and resolves this requirement against the repository's 1.x release tags. Swift Package Manager clones the whole repository, so the first resolve takes a little longer than for a Swift-only repository.

Or in Xcode: **File › Add Package Dependencies…** and paste the repository URL.

Add `Idenplane` to your target:

```swift
.target(
    name: "MyApp",
    dependencies: [
        .product(name: "Idenplane", package: "idenplane")
    ]
)
```

## Setup

### 1. Register a redirect URI

In your Idenplane admin console, register your app's custom URL scheme as a redirect URI. For example:

```
com.example.myapp://callback
```

### 2. Configure URL scheme (for custom scheme redirects)

In `Info.plist`:

```xml
<key>CFBundleURLTypes</key>
<array>
  <dict>
    <key>CFBundleURLSchemes</key>
    <array>
      <string>com.example.myapp</string>
    </array>
  </dict>
</array>
```

### 3. Create the client

```swift
import Idenplane

let authMe = IdenplaneClient(
    serverUrl: URL(string: "https://auth.example.com")!,
    realm: "my-realm",
    clientId: "my-mobile-app",
    redirectUri: "com.example.myapp://callback"
)
```

Or using the full `AuthConfig`:

```swift
let config = AuthConfig(
    serverUrl: URL(string: "https://auth.example.com")!,
    realm: "my-realm",
    clientId: "my-mobile-app",
    redirectUri: "com.example.myapp://callback",
    scopes: ["openid", "profile", "email"],
    autoRefresh: true,
    refreshBuffer: 30
)
let authMe = IdenplaneClient(config: config)
```

## Login flow

```swift
// In a SwiftUI view:
Button("Sign in") {
    Task {
        do {
            try await authMe.login()
            print("Logged in!")
        } catch {
            print("Login error: \(error.localizedDescription)")
        }
    }
}
```

`login()` opens an `ASWebAuthenticationSession` (Safari-based in-app browser) that navigates to the Idenplane authorization endpoint. When the user completes authentication, the browser redirects back to your app, and the SDK automatically exchanges the authorization code for tokens.

If your app manages the browser, open the URL returned by `try await authMe.authorizationURL()`. Pass the callback URL to `try await authMe.handleRedirectURL(callbackURL)`.

Both flows save the state, PKCE verifier and a fresh OIDC nonce in the Keychain. If the code exchange returns an ID token, the SDK checks that its nonce matches the request before saving any tokens. Starting another login for the same realm and client replaces the pending one.

### Open the login page in the app's language

`login(options:)` takes optional authorization request parameters (Idenplane 0.21.0+ tags):

```swift
// ui_locales: open the login page in the app's language
try await authMe.login(options: LoginOptions(uiLocales: Locale.preferredLanguages))

// Prefill the user, force re-authentication, or go straight to an identity provider
try await authMe.login(options: LoginOptions(loginHint: "alice@example.com", prompt: "login"))
try await authMe.login(options: LoginOptions(idpHint: "google"))
try await authMe.login(options: LoginOptions(acrValues: ["mfa"], extraParams: ["max_age": "300"]))
```

| Option | Sent as |
|--------|---------|
| `uiLocales` | `ui_locales` (space-separated) |
| `loginHint` | `login_hint` |
| `prompt` | `prompt` (`login`, `consent`, `select_account`, `none`) |
| `acrValues` | `acr_values` (space-separated) |
| `idpHint` | `kc_idp_hint` |
| `extraParams` | as given |

To send a language on every login, set `AuthConfig(..., uiLocales: ["ar"])`; `LoginOptions.uiLocales` wins. The named options win over an `extraParams` entry of the same name, and `extraParams` cannot set `client_id`, `redirect_uri`, `response_type`, `state`, `nonce`, `code_challenge`, `code_challenge_method` or `scope`: `login(options:)` throws `InvalidLoginOptionError`.

## Checking authentication state

```swift
if authMe.isAuthenticated {
    print("User is logged in")
}
```

## Accessing the access token

```swift
if let token = authMe.getAccessToken() {
    // Attach to API requests
    var request = URLRequest(url: apiURL)
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
}
```

## Fetching user info

```swift
do {
    let user = try await authMe.getUserInfo()
    print("Hello, \(user.name ?? user.preferredUsername ?? "unknown")")
    print("Email: \(user.email ?? "n/a")")
} catch {
    print("Failed to fetch user info: \(error)")
}
```

## Token refresh

Token refresh happens automatically in the background when `autoRefresh: true` (the default).

To refresh manually:

```swift
do {
    try await authMe.refreshToken()
} catch IdenplaneError.noRefreshToken {
    // Prompt user to log in again
} catch {
    print("Refresh failed: \(error)")
}
```

## DPoP-bound tokens

Set `dpop: true` to bind the authorization code, access token and refresh token to an ES256 key. The SDK keeps a Secure Enclave key where available and uses a device-local Keychain key on other devices. The same key is available across app restarts. Token requests and UserInfo handle DPoP nonce challenges automatically and retry once.

```swift
let client = IdenplaneClient(config: AuthConfig(
    serverUrl: URL(string: "https://id.example.com")!,
    realm: "acme",
    clientId: "mobile",
    redirectUri: "com.example.app://callback",
    dpop: true
))
```

For a DPoP-protected API, send the same access token used to create the proof.

```swift
@MainActor
func ordersRequest(client: IdenplaneClient, nonce: String? = nil) throws -> URLRequest {
    guard let token = client.getAccessToken() else {
        throw IdenplaneError.notAuthenticated
    }
    let url = URL(string: "https://api.example.com/orders?limit=10")!
    guard let proof = try client.createDpopProof(method: "GET", url: url, accessToken: token, nonce: nonce) else {
        throw IdenplaneError.notAuthenticated
    }
    var request = URLRequest(url: url)
    request.setValue("DPoP \(token)", forHTTPHeaderField: "Authorization")
    request.setValue(proof, forHTTPHeaderField: "DPoP")
    return request
}
```

Generate a new proof for each request. If your API returns HTTP 401 with a `DPoP` challenge containing `error="use_dpop_nonce"` and a `DPoP-Nonce` header, use that nonce for one retry. Users with an existing Bearer session can sign in again to obtain bound tokens before calling a DPoP-only API.

## Biometric authentication

Require Face ID or Touch ID before granting access to the token:

```swift
do {
    let token = try await authMe.getAccessToken(
        biometricReason: "Authenticate to access your account"
    )
    // token is only returned after successful biometric verification
} catch IdenplaneError.biometricAuthFailed(let reason) {
    print("Biometric failed: \(reason)")
}
```

### Checking availability

```swift
let biometric = BiometricAuth()
switch biometric.biometryType {
case .faceID:   print("Face ID available")
case .touchID:  print("Touch ID available")
case .opticID:  print("Optic ID available")
case .none:     print("No biometrics — passcode only")
}
```

## Logout

```swift
await authMe.logout()
// Tokens are cleared from Keychain and the server session is terminated.
```

## Error handling

All errors are typed as `IdenplaneError`:

```swift
do {
    try await authMe.login()
} catch IdenplaneError.stateMismatch {
    // Possible CSRF — abort
} catch IdenplaneError.serverError(let message) {
    print("Server returned: \(message)")
} catch IdenplaneError.networkError(let underlying) {
    print("Network: \(underlying)")
} catch {
    print("Unknown error: \(error)")
}
```

| Error | Description |
|-------|-------------|
| `notAuthenticated` | No valid session exists |
| `tokenExpired` | Access token has expired |
| `noRefreshToken` | No refresh token in storage |
| `stateMismatch` | OAuth state parameter mismatch (possible CSRF) |
| `pkceVerifierMissing` | PKCE verifier not found in storage |
| `networkError` | Underlying URLSession / transport error |
| `serverError` | Non-2xx response from Idenplane server |
| `biometricAuthFailed` | Face ID / Touch ID / passcode authentication failed |
| `discoveryFailed` | Could not fetch the OIDC discovery document |
| `callbackError` | Authorization callback error, including a missing or mismatched ID token nonce |

## Thread safety

`IdenplaneClient` is annotated `@MainActor`. All public methods must be called from the main actor. The SDK internally uses `async/await` for network and biometric operations.

## Complete SwiftUI example

```swift
import SwiftUI
import Idenplane

@MainActor
class AuthViewModel: ObservableObject {
    let client = IdenplaneClient(
        serverUrl: URL(string: "https://auth.example.com")!,
        realm: "demo",
        clientId: "swiftui-app",
        redirectUri: "com.example.swiftui://callback"
    )

    @Published var user: User?
    @Published var errorMessage: String?

    func login() {
        Task {
            do {
                try await client.login()
                user = try await client.getUserInfo()
            } catch {
                errorMessage = error.localizedDescription
            }
        }
    }

    func logout() {
        Task {
            await client.logout()
            user = nil
        }
    }
}

struct ContentView: View {
    @StateObject private var vm = AuthViewModel()

    var body: some View {
        VStack(spacing: 20) {
            if let user = vm.user {
                Text("Welcome, \(user.name ?? "User")!")
                Button("Logout", action: vm.logout)
            } else {
                Button("Sign in with Idenplane", action: vm.login)
            }
            if let error = vm.errorMessage {
                Text(error).foregroundColor(.red)
            }
        }
        .padding()
    }
}
```

## Live tests

On macOS, run `swift test --filter LiveServerTests` from the repository root with `IDENPLANE_LIVE_URL` set to the test server's base URL and `IDENPLANE_LIVE_ADMIN_KEY` set to its admin API key. Without both variables, the tests skip. Each test creates and deletes its own realm and uses the macOS Keychain.

## License

MIT — see the [LICENSE](./LICENSE) file.
