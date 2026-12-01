package com.idenplane.sdk

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.Json
import java.net.HttpURLConnection
import java.net.URL
import java.util.Base64

/**
 * Main entry point for the Idenplane Android SDK.
 *
 * Manages the full OAuth 2.0 PKCE login flow, secure token storage via
 * [EncryptedSharedPreferences][androidx.security.crypto.EncryptedSharedPreferences],
 * automatic token refresh, and optional biometric gating.
 *
 * ## Quick start
 * ```kotlin
 * val config = AuthConfig(
 *     serverUrl  = "https://auth.example.com",
 *     realm      = "my-realm",
 *     clientId   = "my-android-app",
 *     redirectUri = "com.example.myapp://callback"
 * )
 * val authMe = IdenplaneClient(applicationContext, config)
 *
 * // In your Activity:
 * authMe.login(activity)
 *
 * // In Activity.onNewIntent / onResume handle the redirect:
 * authMe.handleRedirectIntent(intent)
 * ```
 */
class IdenplaneClient internal constructor(
    private val context: Context,
    private val config: AuthConfig,
    private val storage: TokenStorage,
) {

    /**
     * Public constructor — builds the real AndroidKeyStore-backed [TokenStorage]. The
     * three-arg primary constructor above is `internal` so tests can inject a plain
     * (non-encrypted) [TokenStorage] instead, since AndroidKeyStore has no Robolectric shadow
     * and cannot run outside a real device/emulator.
     */
    constructor(context: Context, config: AuthConfig) :
        this(context, config, TokenStorage(context, config.realm, config.clientId))

    // -----------------------------------------------------------------------
    // Internal state
    // -----------------------------------------------------------------------

    private val json        = Json { ignoreUnknownKeys = true }
    private val scope       = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile private var oidcConfig  : OIDCConfiguration? = null
    /** Epoch-milliseconds of the last successful discovery fetch (used for TTL eviction). */
    @Volatile private var oidcConfigFetchedAt: Long? = null
    /** Guards concurrent access to the discovery cache. */
    private val discoveryMutex = Mutex()
    /** Discovery documents are re-fetched after this interval (1 hour). */
    private val discoveryTtlMs: Long = 3_600_000L
    private var refreshJob  : Job? = null

    // -----------------------------------------------------------------------
    // Convenience constructor (flat parameters)
    // -----------------------------------------------------------------------

    constructor(
        context: Context,
        serverUrl: String,
        realm: String,
        clientId: String,
        redirectUri: String,
        scopes: List<String> = listOf("openid", "profile", "email"),
    ) : this(
        context,
        AuthConfig(
            serverUrl   = serverUrl,
            realm       = realm,
            clientId    = clientId,
            redirectUri = redirectUri,
            scopes      = scopes,
        )
    )

    // -----------------------------------------------------------------------
    // Authentication state
    // -----------------------------------------------------------------------

    /** `true` if a valid (non-expired) access token is in storage. */
    val isAuthenticated: Boolean
        get() = storage.accessToken?.let { !isTokenExpired(it) } ?: false

    private val _authState = MutableStateFlow(isAuthenticated)

    /**
     * Reactive view of [isAuthenticated], for UI layers that need to react to auth changes
     * instead of polling (e.g. Compose's `collectAsState()` — see [collectAuthStateAsState]).
     *
     * This emits on login, logout, and refresh outcomes — it does *not* emit purely from time
     * passing, so a token that silently expires between those events won't flip this to `false`
     * on its own. Callers that need up-to-the-second accuracy should still consult
     * [isAuthenticated] or [getAccessToken] directly.
     */
    val authState: StateFlow<Boolean> = _authState.asStateFlow()

    // -----------------------------------------------------------------------
    // Login
    // -----------------------------------------------------------------------

    /**
     * Start the OAuth 2.0 PKCE login flow using Chrome Custom Tabs.
     *
     * This opens the Idenplane authorization endpoint in a Chrome Custom Tab.
     * When the user completes authentication the browser redirects to your
     * [AuthConfig.redirectUri]. Call [handleRedirectIntent] in your Activity's
     * `onNewIntent` / `onResume` to complete the flow.
     *
     * Pass [options] to add authorization request parameters, e.g.
     * `login(activity, LoginOptions(uiLocales = listOf("ar")))` opens the login page in Arabic.
     *
     * @param activity The hosting [FragmentActivity].
     * @param options  Optional authorization request parameters (`ui_locales`, `login_hint`,
     *                 `prompt`, `acr_values`, `kc_idp_hint`, others).
     */
    suspend fun login(activity: FragmentActivity, options: LoginOptions = LoginOptions()) {
        val oidc = fetchDiscovery()

        val verifier  = PKCEHelper.generateCodeVerifier()
        val challenge = PKCEHelper.generateCodeChallenge(verifier)
        val state     = PKCEHelper.generateState()

        storage.pkceVerifier = verifier
        storage.authState    = state

        val authUri = buildAuthorizationUri(oidc.authorizationEndpoint, config, state, challenge, options)

        val customTabsIntent = CustomTabsIntent.Builder()
            .setShowTitle(true)
            .build()

        customTabsIntent.launchUrl(activity, authUri)
    }

    // -----------------------------------------------------------------------
    // Callback / redirect handling
    // -----------------------------------------------------------------------

    /**
     * Handle the redirect Intent sent to your Activity after authorization.
     *
     * Call this from `Activity.onNewIntent` and from `Activity.onResume`
     * (for the case where the Activity was recreated).
     *
     * ```kotlin
     * override fun onNewIntent(intent: Intent?) {
     *     super.onNewIntent(intent)
     *     lifecycleScope.launch {
     *         authMe.handleRedirectIntent(intent)
     *     }
     * }
     * ```
     *
     * @param intent The intent received by the Activity.
     * @return `true` if the intent was an Idenplane callback and was handled successfully.
     */
    suspend fun handleRedirectIntent(intent: Intent?): Boolean {
        val uri = intent?.data ?: return false
        // Use exact URI comparison (scheme + host + path) to prevent a crafted
        // URI such as "com.example.myapp://callback.evil.com" from being accepted
        // by a prefix match against "com.example.myapp://callback".
        val incomingBase = uri.buildUpon().clearQuery().fragment(null).build()
        val expectedBase = Uri.parse(config.redirectUri).buildUpon().clearQuery().fragment(null).build()
        if (incomingBase != expectedBase) return false

        val oidc = fetchDiscovery()

        val error = uri.getQueryParameter("error")
        if (error != null) {
            val description = uri.getQueryParameter("error_description") ?: error
            throw IdenplaneException.CallbackError(description)
        }

        val code = uri.getQueryParameter("code")
            ?: throw IdenplaneException.CallbackError("Missing authorization code")

        val returnedState = uri.getQueryParameter("state")
        val storedState   = storage.authState
        if (storedState == null || returnedState != storedState) {
            throw IdenplaneException.StateMismatch()
        }

        val verifier = storage.pkceVerifier
            ?: throw IdenplaneException.PkceVerifierMissing()

        val tokens = exchangeCode(code, verifier, oidc.tokenEndpoint)
        storage.store(tokens)
        storage.pkceVerifier = null
        storage.authState    = null
        _authState.value = true

        scheduleAutoRefresh()
        return true
    }

    // -----------------------------------------------------------------------
    // Logout
    // -----------------------------------------------------------------------

    /**
     * Clear local tokens and revoke the server-side session.
     *
     * Always sends a silent back-channel request to revoke the refresh token. That alone
     * cannot clear a browser-side session cookie set during [login] — a back-channel call from
     * the app's own HTTP client isn't the browser — so pass [activity] to additionally open the
     * end-session endpoint in a Custom Tab, which does clear it. That request is not given a
     * redirect back to the app: deliberately, since one would land in [handleRedirectIntent] and
     * be misread as a failed login callback (no `code`, no `error`). The tab is left showing a
     * blank response for the user to dismiss. This requires a stored ID token (`id_token_hint`);
     * if none is available, [activity] is ignored and this falls back to back-channel-only logout.
     *
     * @param activity Pass a [FragmentActivity] to also clear the browser-side session via a
     *                 Custom Tab, or `null` for a silent, no-UI logout.
     */
    suspend fun logout(activity: FragmentActivity? = null) {
        val refreshToken = storage.refreshToken
        val idToken      = storage.idToken
        val oidc         = runCatching { fetchDiscovery() }.getOrNull()

        if (refreshToken != null && oidc?.endSessionEndpoint != null) {
            runCatching {
                httpPost(
                    url  = oidc.endSessionEndpoint,
                    body = "refresh_token=${Uri.encode(refreshToken)}&client_id=${Uri.encode(config.clientId)}",
                    contentType = "application/x-www-form-urlencoded",
                )
            }
        }

        if (activity != null && idToken != null && oidc?.endSessionEndpoint != null) {
            runCatching {
                CustomTabsIntent.Builder().build()
                    .launchUrl(activity, buildEndSessionUri(oidc.endSessionEndpoint, idToken))
            }
        }

        cancelAutoRefresh()
        storage.clear()
        _authState.value = false
    }

    // -----------------------------------------------------------------------
    // Token access
    // -----------------------------------------------------------------------

    /**
     * Returns the current access token, or `null` if not authenticated or expired.
     */
    fun getAccessToken(): String? {
        val token = storage.accessToken ?: return null
        return if (isTokenExpired(token)) null else token
    }

    /**
     * Returns the current access token gated behind a biometric prompt.
     *
     * @param activity The hosting [FragmentActivity].
     * @param title    Title shown in the biometric dialog.
     * @throws [IdenplaneException.BiometricAuthFailed] if authentication fails.
     */
    suspend fun getAccessToken(
        activity: FragmentActivity,
        title: String = "Authenticate to access your account",
    ): String? {
        BiometricAuth(activity).authenticate(title = title)
        return getAccessToken()
    }

    // -----------------------------------------------------------------------
    // Token refresh
    // -----------------------------------------------------------------------

    /**
     * Refresh the access token using the stored refresh token.
     *
     * @throws [IdenplaneException.NoRefreshToken] if no refresh token is available.
     * @throws [IdenplaneException.ServerError] if the server rejects the refresh.
     */
    suspend fun refreshToken() {
        val oidc          = fetchDiscovery()
        val refreshToken  = storage.refreshToken ?: throw IdenplaneException.NoRefreshToken()

        val body = listOf(
            "grant_type"    to "refresh_token",
            "refresh_token" to refreshToken,
            "client_id"     to config.clientId,
        ).formEncode()

        val responseBody = try {
            httpPost(
                url         = oidc.tokenEndpoint,
                body        = body,
                contentType = "application/x-www-form-urlencoded",
            )
        } catch (e: IdenplaneException.ServerError) {
            // On a 4xx the server definitively rejects the refresh token
            // (e.g. invalid_grant, revoked session).  Clear stored tokens so
            // isAuthenticated returns false and the caller can redirect to login.
            // On 5xx / network errors the tokens may still be valid, so we only
            // clear on errors that originate from a 4xx response.
            val message = e.message ?: ""
            if (message.startsWith("HTTP 4") ||
                message.contains("invalid_grant") ||
                message.contains("Token is not active")
            ) {
                cancelAutoRefresh()
                storage.clear()
                _authState.value = false
            }
            throw e
        }

        val tokens = json.decodeFromString<TokenResponse>(responseBody)
        storage.store(tokens)
        _authState.value = true
        scheduleAutoRefresh()
    }

    // -----------------------------------------------------------------------
    // User Info
    // -----------------------------------------------------------------------

    /**
     * Fetch the current user's profile from the userinfo endpoint.
     *
     * @throws [IdenplaneException.NotAuthenticated] if no valid token is available.
     */
    suspend fun getUserInfo(): User {
        val accessToken = getAccessToken() ?: throw IdenplaneException.NotAuthenticated()
        val oidc        = fetchDiscovery()

        val responseBody = httpGet(
            url     = oidc.userinfoEndpoint,
            headers = mapOf("Authorization" to "Bearer $accessToken"),
        )

        return json.decodeFromString(responseBody)
    }

    // -----------------------------------------------------------------------
    // Lifecycle
    // -----------------------------------------------------------------------

    /**
     * Cancel background coroutines (auto-refresh). Call from `Activity.onDestroy`
     * or when the client is no longer needed.
     */
    fun destroy() {
        scope.cancel()
    }

    // -----------------------------------------------------------------------
    // Discovery
    // -----------------------------------------------------------------------

    private suspend fun fetchDiscovery(): OIDCConfiguration {
        // Fast path: check without the lock first (both fields are @Volatile).
        val cachedAt = oidcConfigFetchedAt
        val cached   = oidcConfig
        if (cached != null && cachedAt != null &&
            System.currentTimeMillis() - cachedAt < discoveryTtlMs
        ) {
            return cached
        }

        // Slow path: acquire the mutex so only one coroutine fetches at a time.
        return discoveryMutex.withLock {
            // Re-check inside the lock in case another coroutine already fetched
            // while we were waiting (double-checked locking pattern).
            val lockedAt = oidcConfigFetchedAt
            val locked   = oidcConfig
            if (locked != null && lockedAt != null &&
                System.currentTimeMillis() - lockedAt < discoveryTtlMs
            ) {
                return@withLock locked
            }

            // Cache absent or expired — clear before fetching so a failed request
            // does not leave stale data in place.
            oidcConfig = null
            oidcConfigFetchedAt = null

            val body   = httpGet(config.discoveryUrl)
            val result = json.decodeFromString<OIDCConfiguration>(body)
            oidcConfig = result
            oidcConfigFetchedAt = System.currentTimeMillis()
            result
        }
    }

    // -----------------------------------------------------------------------
    // Code exchange
    // -----------------------------------------------------------------------

    private suspend fun exchangeCode(
        code: String,
        verifier: String,
        tokenEndpoint: String,
    ): TokenResponse {
        val body = listOf(
            "grant_type"    to "authorization_code",
            "code"          to code,
            "redirect_uri"  to config.redirectUri,
            "client_id"     to config.clientId,
            "code_verifier" to verifier,
        ).formEncode()

        val responseBody = httpPost(
            url         = tokenEndpoint,
            body        = body,
            contentType = "application/x-www-form-urlencoded",
        )

        return json.decodeFromString(responseBody)
    }

    // -----------------------------------------------------------------------
    // Auto-refresh
    // -----------------------------------------------------------------------

    private fun scheduleAutoRefresh() {
        if (!config.autoRefresh) return
        cancelAutoRefresh()

        val token  = storage.accessToken ?: return
        val expiry = jwtExpiry(token) ?: return
        val now    = System.currentTimeMillis() / 1_000L
        val delay  = maxOf(0, expiry - now - config.refreshBuffer) * 1_000L

        refreshJob = scope.launch {
            delay(delay)
            // Issue #457: runCatching previously discarded the Result, so any
            // refresh failure (network error, revoked token, etc.) was silently
            // swallowed. Log failures so they are at least visible in Logcat;
            // callers who need programmatic handling should call refreshToken()
            // directly and catch IdenplaneException themselves.
            runCatching { refreshToken() }
                .onFailure { err ->
                    android.util.Log.e("Idenplane", "Auto-refresh failed: ${err.message}", err)
                }
        }
    }

    private fun cancelAutoRefresh() {
        refreshJob?.cancel()
        refreshJob = null
    }

    // -----------------------------------------------------------------------
    // JWT helpers
    // -----------------------------------------------------------------------

    private fun isTokenExpired(token: String): Boolean {
        val exp = jwtExpiry(token) ?: return true
        return System.currentTimeMillis() / 1_000L >= exp
    }

    private fun jwtExpiry(token: String): Long? {
        val parts = token.split(".")
        if (parts.size != 3) return null

        return runCatching {
            val decoded = Base64.getUrlDecoder().decode(parts[1])
            val payload = String(decoded, Charsets.UTF_8)
            val json    = org.json.JSONObject(payload)
            json.getLong("exp")
        }.getOrNull()
    }

    // -----------------------------------------------------------------------
    // HTTP helpers
    // -----------------------------------------------------------------------

    private suspend fun httpGet(
        url: String,
        headers: Map<String, String> = emptyMap(),
    ): String = kotlinx.coroutines.withContext(Dispatchers.IO) {
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            headers.forEach { (k, v) -> setRequestProperty(k, v) }
            connectTimeout = 15_000
            readTimeout    = 15_000
        }

        try {
            connection.connect()
            val code   = connection.responseCode
            // For error responses the JVM throws if inputStream is read; use
            // errorStream instead so we can surface a meaningful message.
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val body   = stream?.bufferedReader()?.readText() ?: ""

            if (code !in 200..299) {
                throw IdenplaneException.ServerError("HTTP $code: $body")
            }
            body
        } finally {
            connection.disconnect()
        }
    }

    private suspend fun httpPost(
        url: String,
        body: String,
        contentType: String,
        headers: Map<String, String> = emptyMap(),
    ): String = kotlinx.coroutines.withContext(Dispatchers.IO) {
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput      = true
            setRequestProperty("Content-Type", contentType)
            headers.forEach { (k, v) -> setRequestProperty(k, v) }
            connectTimeout = 15_000
            readTimeout    = 15_000
        }

        try {
            connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }

            val code     = connection.responseCode
            val stream   = if (code in 200..299) connection.inputStream else connection.errorStream
            val response = stream?.bufferedReader()?.readText() ?: ""

            if (code !in 200..299) {
                val message = runCatching {
                    val jo = org.json.JSONObject(response)
                    jo.optString("error_description").ifBlank { jo.optString("error") }
                }.getOrNull() ?: "HTTP $code"
                throw IdenplaneException.ServerError(message)
            }
            response
        } finally {
            connection.disconnect()
        }
    }

    // -----------------------------------------------------------------------
    // Form encoding helper
    // -----------------------------------------------------------------------

    private fun List<Pair<String, String>>.formEncode(): String =
        joinToString("&") { (k, v) ->
            "${Uri.encode(k)}=${Uri.encode(v)}"
        }

    companion object {
        /**
         * The authorization request URI of [login], extracted so it is unit-testable without a
         * Custom Tab. [LoginOptions.extraParams] are added first, then the named options (which
         * win), then the fixed parameters, which nothing can override.
         */
        internal fun buildAuthorizationUri(
            authorizationEndpoint: String,
            config: AuthConfig,
            state: String,
            codeChallenge: String,
            options: LoginOptions = LoginOptions(),
        ): Uri {
            val params = LinkedHashMap<String, String>()
            params["response_type"]         = "code"
            params["client_id"]             = config.clientId
            params["redirect_uri"]          = config.redirectUri
            params["scope"]                 = config.scopes.joinToString(" ")
            params["state"]                 = state
            params["code_challenge"]        = codeChallenge
            params["code_challenge_method"] = "S256"

            val optional = LinkedHashMap<String, String>(options.extraParams)
            val uiLocales = options.uiLocales ?: config.uiLocales
            fun putNamed(key: String, value: String?) {
                if (!value.isNullOrBlank()) optional[key] = value
            }
            putNamed("ui_locales",  uiLocales.filter { it.isNotBlank() }.joinToString(" "))
            putNamed("login_hint",  options.loginHint)
            putNamed("prompt",      options.prompt)
            putNamed("acr_values",  options.acrValues?.filter { it.isNotBlank() }?.joinToString(" "))
            putNamed("kc_idp_hint", options.idpHint)
            for ((key, value) in optional) {
                // LoginOptions refuses these already; never let them replace a fixed parameter.
                if (key !in LoginOptions.PROTECTED_PARAMS) params[key] = value
            }

            val builder = Uri.parse(authorizationEndpoint).buildUpon()
            for ((key, value) in params) builder.appendQueryParameter(key, value)
            return builder.build()
        }

        /**
         * Extracted so the logout Custom Tab's URI is unit-testable without needing a real
         * Activity/CustomTabsIntent. Deliberately omits `post_logout_redirect_uri` — see
         * [logout]'s doc comment for why.
         */
        internal fun buildEndSessionUri(endSessionEndpoint: String, idToken: String): Uri =
            Uri.parse(endSessionEndpoint).buildUpon()
                .appendQueryParameter("id_token_hint", idToken)
                .build()
    }
}
