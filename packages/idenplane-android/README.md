# Idenplane Android SDK

Native Kotlin SDK for the [Idenplane](https://github.com/idenplane/idenplane) Identity and Access Management server.

Implements the **OAuth 2.0 Authorization Code flow with PKCE** (RFC 7636) using Chrome Custom Tabs. Tokens are stored securely with `EncryptedSharedPreferences` (AES-256-GCM) and optional biometric gating via `BiometricPrompt` is built in.

## Requirements

| Requirement      | Version      |
|------------------|--------------|
| Kotlin           | 1.9+         |
| Android minSdk   | 24 (Android 7.0) |
| Android targetSdk| 34 (Android 14)  |
| AGP              | 8.x          |

## Installation

> [!NOTE]
> This SDK isn't published to Maven Central yet. The coordinates below are what it will resolve to once released — check the [GitHub releases page](https://github.com/idenplane/idenplane/releases) before using them in a real project.

### Gradle (Kotlin DSL)

`mavenCentral()` is part of the default Gradle repositories — no extra repository setup is needed:

```kotlin
dependencies {
    implementation("com.idenplane:idenplane-android:1.1.0")
}
```

### Required permissions in AndroidManifest.xml

```xml
<uses-permission android:name="android.permission.INTERNET" />
```

## Setup

### 1. Register a redirect URI

In your Idenplane admin console, register a custom scheme redirect URI for your app:

```
com.example.myapp://callback
```

### 2. Add an intent filter to your Activity

In `AndroidManifest.xml`, register the Activity that will handle the OAuth callback:

```xml
<activity
    android:name=".MainActivity"
    android:launchMode="singleTop"
    android:exported="true">

    <intent-filter>
        <action android:name="android.intent.action.VIEW" />
        <category android:name="android.intent.category.DEFAULT" />
        <category android:name="android.intent.category.BROWSABLE" />
        <data
            android:scheme="com.example.myapp"
            android:host="callback" />
    </intent-filter>
</activity>
```

### 3. Create the client

```kotlin
import com.idenplane.sdk.AuthConfig
import com.idenplane.sdk.IdenplaneClient

val authMe = IdenplaneClient(
    context     = applicationContext,
    serverUrl   = "https://auth.example.com",
    realm       = "my-realm",
    clientId    = "my-android-app",
    redirectUri = "com.example.myapp://callback"
)
```

Or using `AuthConfig`:

```kotlin
val config = AuthConfig(
    serverUrl    = "https://auth.example.com",
    realm        = "my-realm",
    clientId     = "my-android-app",
    redirectUri  = "com.example.myapp://callback",
    scopes       = listOf("openid", "profile", "email"),
    autoRefresh  = true,
    refreshBuffer = 30
)
val authMe = IdenplaneClient(applicationContext, config)
```

## Login flow

```kotlin
// In your Activity or Fragment:
binding.signInButton.setOnClickListener {
    lifecycleScope.launch {
        try {
            authMe.login(this@MainActivity)
            // Browser opens — wait for the redirect callback
        } catch (e: IdenplaneException) {
            showError(e.message)
        }
    }
}
```

### Open the login page in the app's language

`login()` takes optional authorization request parameters (1.1.0+):

```kotlin
import com.idenplane.sdk.LoginOptions
import java.util.Locale

// ui_locales: open the login page in the app's language
authMe.login(this@MainActivity, LoginOptions(uiLocales = listOf(Locale.getDefault().toLanguageTag())))

// Prefill the user, force re-authentication, or go straight to an identity provider
authMe.login(this@MainActivity, LoginOptions(loginHint = "alice@example.com", prompt = "login"))
authMe.login(this@MainActivity, LoginOptions(idpHint = "google"))
authMe.login(this@MainActivity, LoginOptions(acrValues = listOf("mfa"), extraParams = mapOf("max_age" to "300")))
```

| Option | Sent as |
|--------|---------|
| `uiLocales` | `ui_locales` (space-separated) |
| `loginHint` | `login_hint` |
| `prompt` | `prompt` (`login`, `consent`, `select_account`, `none`) |
| `acrValues` | `acr_values` (space-separated) |
| `idpHint` | `kc_idp_hint` |
| `extraParams` | as given |

To send a language on every login, set `AuthConfig(uiLocales = listOf("ar"), ...)`; `LoginOptions.uiLocales` wins. The named options win over an `extraParams` entry of the same name, and `extraParams` cannot set `client_id`, `redirect_uri`, `response_type`, `state`, `nonce`, `code_challenge`, `code_challenge_method` or `scope`: `LoginOptions` throws `IllegalArgumentException`.

### Handle the redirect callback

In your `Activity`, override `onNewIntent` (and optionally `onResume`):

```kotlin
override fun onNewIntent(intent: Intent?) {
    super.onNewIntent(intent)
    handleAuthCallback(intent)
}

override fun onResume() {
    super.onResume()
    handleAuthCallback(intent)
}

private fun handleAuthCallback(intent: Intent?) {
    lifecycleScope.launch {
        try {
            val handled = authMe.handleRedirectIntent(intent)
            if (handled) {
                // Login successful — navigate to home screen
                navigateToHome()
            }
        } catch (e: IdenplaneException.StateMismatch) {
            showError("Security error: state mismatch")
        } catch (e: IdenplaneException.CallbackError) {
            showError("Login failed: ${e.message}")
        }
    }
}
```

## Checking authentication state

```kotlin
if (authMe.isAuthenticated) {
    println("User is logged in")
}
```

## Accessing the access token

```kotlin
val token = authMe.getAccessToken()
if (token != null) {
    // Attach to API requests
    val request = Request.Builder()
        .url(apiUrl)
        .header("Authorization", "Bearer $token")
        .build()
}
```

## Fetching user info

```kotlin
lifecycleScope.launch {
    try {
        val user = authMe.getUserInfo()
        println("Hello, ${user.name ?: user.preferredUsername ?: "User"}")
        println("Email: ${user.email}")
    } catch (e: IdenplaneException.NotAuthenticated) {
        redirectToLogin()
    }
}
```

## Token refresh

Token refresh runs automatically in the background when `autoRefresh = true` (default).

To refresh manually:

```kotlin
lifecycleScope.launch {
    try {
        authMe.refreshToken()
    } catch (e: IdenplaneException.NoRefreshToken) {
        // Prompt user to log in again
        redirectToLogin()
    } catch (e: IdenplaneException) {
        showError("Refresh failed: ${e.message}")
    }
}
```

## DPoP-bound tokens

Set `dpop = true` to bind the authorization code, access token and refresh token to an ES256 key. The SDK keeps the private key in Android Keystore and reuses it across app restarts. Token requests and UserInfo handle DPoP nonce challenges automatically and retry once.

```kotlin
val config = AuthConfig(
    serverUrl = "https://id.example.com",
    realm = "acme",
    clientId = "mobile",
    redirectUri = "com.example.app://callback",
)
val client = IdenplaneClient(applicationContext, config, dpop = true)
```

In Compose, pass `dpop = true` to `rememberIdenplaneClient(context, config, dpop = true)`.

For a DPoP-protected API, send the same access token used to create the proof.

```kotlin
val token = requireNotNull(client.getAccessToken())
val url = "https://api.example.com/orders?limit=10"
val proof = requireNotNull(client.createDpopProof("GET", url, token))
val headers = mapOf("Authorization" to "DPoP $token", "DPoP" to proof)
```

Generate a new proof for each request. If your API returns HTTP 401 with a `DPoP` challenge containing `error="use_dpop_nonce"` and a `DPoP-Nonce` header, call `createDpopProof` again with that header value as `nonce` and retry once. Users with an existing Bearer session can sign in again to obtain bound tokens before calling a DPoP-only API.

## Biometric authentication

Require fingerprint, face, or device credentials before accessing the token:

```kotlin
lifecycleScope.launch {
    try {
        val token = authMe.getAccessToken(
            activity = this@MainActivity,
            title    = "Verify your identity"
        )
        // token is non-null only after successful biometric auth
        useToken(token)
    } catch (e: IdenplaneException.BiometricAuthFailed) {
        showError("Biometric failed: ${e.message}")
    }
}
```

### Standalone biometric prompt

```kotlin
val biometric = BiometricAuth(activity)

if (biometric.isBiometricAvailable) {
    lifecycleScope.launch {
        try {
            biometric.authenticate(
                title       = "Confirm identity",
                subtitle    = "Access your secure data",
                description = "Use your fingerprint or face to continue"
            )
            // Proceed with sensitive operation
        } catch (e: IdenplaneException.BiometricAuthFailed) {
            showError(e.message)
        }
    }
}
```

## Logout

```kotlin
lifecycleScope.launch {
    authMe.logout()
    // Tokens are cleared locally and the refresh token is revoked server-side.
    redirectToLogin()
}
```

Passing the current `Activity` also clears the browser-side session (a silent back-channel call alone can't touch cookies set during [login](#login-flow)) — requires that a valid ID token was stored from a prior login, and opens a Custom Tab showing a blank response the user has to dismiss (deliberately not redirected back to the app, to avoid it being misread as a login callback):

```kotlin
lifecycleScope.launch {
    authMe.logout(this@MainActivity)
    redirectToLogin()
}
```

## Lifecycle management

Cancel background auto-refresh jobs when the client is no longer needed:

```kotlin
override fun onDestroy() {
    super.onDestroy()
    authMe.destroy()
}
```

## Error handling

All SDK errors are subclasses of `IdenplaneException`:

```kotlin
try {
    authMe.login(activity)
} catch (e: IdenplaneException.StateMismatch) {
    // Possible CSRF — abort and clear state
} catch (e: IdenplaneException.ServerError) {
    showError("Server: ${e.message}")
} catch (e: IdenplaneException.NetworkError) {
    showError("Network: ${e.message}")
} catch (e: IdenplaneException) {
    showError(e.message)
}
```

| Exception | Description |
|-----------|-------------|
| `NotAuthenticated` | No valid session exists |
| `TokenExpired` | Access token has expired |
| `NoRefreshToken` | No refresh token in storage |
| `StateMismatch` | OAuth state parameter mismatch (possible CSRF) |
| `PkceVerifierMissing` | PKCE verifier missing from storage |
| `NetworkError` | HTTP / IO error |
| `ServerError` | Non-2xx response from the Idenplane server |
| `CallbackError` | Error present in the redirect callback URI |
| `DiscoveryFailed` | OIDC discovery document fetch failed |
| `BiometricAuthFailed` | Biometric / device credential authentication failed |
| `LoginCancelled` | User cancelled the login flow |

## Complete ViewModel example

```kotlin
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.idenplane.sdk.IdenplaneClient
import com.idenplane.sdk.IdenplaneException
import com.idenplane.sdk.User
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

class AuthViewModel(private val authMe: IdenplaneClient) : ViewModel() {

    private val _user = MutableStateFlow<User?>(null)
    val user: StateFlow<User?> = _user

    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error

    fun login(activity: androidx.fragment.app.FragmentActivity) {
        viewModelScope.launch {
            runCatching { authMe.login(activity) }
                .onFailure { _error.value = it.message }
        }
    }

    fun handleCallback(intent: android.content.Intent?) {
        viewModelScope.launch {
            runCatching {
                val handled = authMe.handleRedirectIntent(intent)
                if (handled) {
                    _user.value = authMe.getUserInfo()
                }
            }.onFailure { _error.value = it.message }
        }
    }

    fun logout() {
        viewModelScope.launch {
            authMe.logout()
            _user.value = null
        }
    }
}
```

## Jetpack Compose

Compose support is optional — `Compose.kt`'s dependencies are `compileOnly`, so plain View-based apps don't pull in the Compose runtime. To use it, add Compose to your own app:

```kotlin
dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.02.00"))
    implementation("androidx.compose.runtime:runtime")
}
```

```kotlin
import com.idenplane.sdk.rememberIdenplaneClient
import com.idenplane.sdk.collectAuthStateAsState

@Composable
fun App(config: AuthConfig) {
    val authMe = rememberIdenplaneClient(LocalContext.current, config)
    val isAuthenticated by authMe.collectAuthStateAsState()

    if (isAuthenticated) HomeScreen() else LoginScreen(authMe)
}
```

`rememberIdenplaneClient` scopes the client to the composition and calls `destroy()` when it leaves. `collectAuthStateAsState` reacts to login/logout/refresh outcomes — see the `authState` doc comment on `IdenplaneClient` for exactly what it does and doesn't cover (it does not poll for token expiry on its own).

## License

MIT — see the [LICENSE](./LICENSE) file.
