package com.idenplane.sdk

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Base64
import androidx.browser.customtabs.CustomTabsIntent
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyPair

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
    dpop: Boolean = false,
    loadDpopKey: () -> KeyPair = { AndroidDpopKeyStore.loadOrCreate(config) },
) {

    /**
     * Public constructor — builds the real AndroidKeyStore-backed [TokenStorage]. The
     * primary constructor is `internal` so tests can inject a plain
     * (non-encrypted) [TokenStorage] instead, since AndroidKeyStore has no Robolectric shadow
     * and cannot run outside a real device/emulator.
     */
    constructor(context: Context, config: AuthConfig) :
        this(context, config, dpop = false)

    /** Creates a client with optional DPoP token binding using an Android Keystore key. */
    constructor(context: Context, config: AuthConfig, dpop: Boolean) :
        this(context, config, TokenStorage(context, config.realm, config.clientId), dpop)

    // -----------------------------------------------------------------------
    // Internal state
    // -----------------------------------------------------------------------

    private val json        = Json { ignoreUnknownKeys = true }
    private val dpopSigner  = if (dpop) DpopSigner(loadDpopKey) else null
    private val scope       = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile private var oidcConfig  : OIDCConfiguration? = null
    /** Epoch-milliseconds of the last successful discovery fetch (used for TTL eviction). */
    @Volatile private var oidcConfigFetchedAt: Long? = null
    /** Guards concurrent access to the discovery cache. */
    private val discoveryMutex = Mutex()
    /** Discovery documents are re-fetched after this interval (1 hour). */
    private val discoveryTtlMs: Long = 3_600_000L
    private var refreshJob  : Job? = null
    private val refreshMonitor = Any()
    private var refreshInFlight: Deferred<Unit>? = null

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
        val dpopJkt = dpopSigner?.let { withContext(Dispatchers.IO) { it.thumbprint() } }

        val verifier  = PKCEHelper.generateCodeVerifier()
        val challenge = PKCEHelper.generateCodeChallenge(verifier)
        val state     = PKCEHelper.generateState()
        val nonce     = PKCEHelper.generateState()

        storage.saveLoginTransaction(state, verifier, nonce)

        val authUri = buildAuthorizationUri(
            oidc.authorizationEndpoint, config, state, challenge, nonce, options, dpopJkt,
        )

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
     * @throws [IdenplaneException.CallbackError] if a returned ID token lacks the expected nonce.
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
        val nonce = storage.authNonce

        val tokens = exchangeCode(code, verifier, oidc.tokenEndpoint)
        // The code has been spent even if the ID token fails validation.
        storage.clearLoginTransaction()
        assertIdTokenNonce(tokens.idToken, nonce)
        storage.store(tokens)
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

    /** Creates a fresh proof for an API request, or returns null when DPoP is disabled. */
    suspend fun createDpopProof(method: String, url: String, accessToken: String, nonce: String? = null): String? =
        dpopSigner?.let { withContext(Dispatchers.IO) { it.proof(method, url, accessToken, nonce) } }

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
     * @throws [IdenplaneException.ClientDestroyed] if the client has been destroyed.
     */
    suspend fun refreshToken() {
        val operation = synchronized(refreshMonitor) {
            if (!scope.isActive) throw IdenplaneException.ClientDestroyed()
            refreshInFlight ?: scope.async(start = CoroutineStart.LAZY) { performRefresh() }.also { pending ->
                refreshInFlight = pending
                pending.invokeOnCompletion {
                    synchronized(refreshMonitor) { refreshInFlight = null }
                }
                pending.start()
            }
        }
        try {
            operation.await()
        } catch (e: CancellationException) {
            // Cancelling a waiter leaves the client-owned refresh running.
            currentCoroutineContext().ensureActive()
            if (!scope.isActive) throw IdenplaneException.ClientDestroyed()
            throw e
        }
    }

    private suspend fun performRefresh() {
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
                signer      = dpopSigner,
            )
        } catch (e: IdenplaneException.ServerError) {
            // The server supplies a human-readable error_description alongside invalid_grant.
            // Keep the session on transient errors and never clear a newer login.
            if (e.httpStatus in 400..499 && e.oauthError == "invalid_grant" &&
                storage.refreshToken == refreshToken
            ) {
                cancelAutoRefresh()
                storage.clear()
                _authState.value = false
            }
            throw e
        }

        val tokens = json.decodeFromString<TokenResponse>(responseBody)
        if (storage.refreshToken != refreshToken) return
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
        val binding = jwtPayload(accessToken)?.optJSONObject("cnf")?.opt("jkt")
        val responseBody = if (binding is String && binding.isNotEmpty()) {
            val signer = dpopSigner ?: throw IdenplaneException.ServerError("DPoP is disabled")
            httpRequest(oidc.userinfoEndpoint, signer = signer, accessToken = accessToken)
        } else {
            httpGet(oidc.userinfoEndpoint, mapOf("Authorization" to "Bearer $accessToken"))
        }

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
            signer      = dpopSigner,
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
            if (storage.accessToken != token) return@launch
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

    private fun assertIdTokenNonce(idToken: String?, expected: String?) {
        if (idToken == null) return
        if (expected.isNullOrEmpty() || jwtPayload(idToken)?.opt("nonce") != expected) {
            throw IdenplaneException.CallbackError("ID token nonce mismatch")
        }
    }

    private fun isTokenExpired(token: String): Boolean {
        val exp = jwtExpiry(token) ?: return true
        return System.currentTimeMillis() / 1_000L >= exp
    }

    private fun jwtExpiry(token: String): Long? =
        runCatching { jwtPayload(token)?.getLong("exp") }.getOrNull()

    private fun jwtPayload(token: String): JSONObject? {
        val parts = token.split(".")
        if (parts.size != 3) return null

        return runCatching {
            val decoded = Base64.decode(parts[1], Base64.URL_SAFE)
            JSONObject(String(decoded, Charsets.UTF_8))
        }.getOrNull()
    }

    // -----------------------------------------------------------------------
    // HTTP helpers
    // -----------------------------------------------------------------------

    private suspend fun httpGet(
        url: String,
        headers: Map<String, String> = emptyMap(),
    ): String = httpRequest(url, headers = headers)

    private suspend fun httpPost(
        url: String,
        body: String,
        contentType: String,
        signer: DpopSigner? = null,
    ): String = httpRequest(url, body, contentType, signer = signer)

    private data class HttpResult(val status: Int, val body: String, val nonce: String?, val challenge: String?)

    private suspend fun httpRequest(
        url: String,
        body: String? = null,
        contentType: String? = null,
        headers: Map<String, String> = emptyMap(),
        signer: DpopSigner? = null,
        accessToken: String? = null,
    ): String = withContext(Dispatchers.IO) {
        val method = if (body == null) "GET" else "POST"
        fun send(nonce: String? = null): HttpResult {
            val proof = signer?.proof(method, url, accessToken, nonce)
            val connection = URL(url).openConnection() as HttpURLConnection
            try {
                connection.requestMethod = method
                connection.connectTimeout = 15_000
                connection.readTimeout = 15_000
                headers.forEach { (name, value) -> connection.setRequestProperty(name, value) }
                if (proof != null) {
                    connection.instanceFollowRedirects = false
                    connection.setRequestProperty("DPoP", proof)
                    if (accessToken != null) connection.setRequestProperty("Authorization", "DPoP $accessToken")
                }
                if (body != null) {
                    connection.doOutput = true
                    connection.setRequestProperty("Content-Type", contentType)
                    connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                } else {
                    connection.connect()
                }
                val status = connection.responseCode
                val stream = if (status in 200..299) connection.inputStream else connection.errorStream
                val response = stream?.bufferedReader()?.use { it.readText() } ?: ""
                if (signer == null) return HttpResult(status, response, null, null)
                val responseNonce = connection.headerFields.entries
                    .filter { it.key.equals("DPoP-Nonce", ignoreCase = true) }
                    .flatMap { it.value }
                    .singleOrNull()?.takeIf { it.isNotBlank() && ',' !in it }
                val challenge = connection.headerFields.entries
                    .filter { it.key.equals("WWW-Authenticate", ignoreCase = true) }
                    .flatMap { it.value }
                    .joinToString(", ")
                if (responseNonce != null) signer.rememberNonce(url, accessToken != null, responseNonce)
                return HttpResult(status, response, responseNonce, challenge)
            } finally {
                connection.disconnect()
            }
        }

        var result = send()
        if (signer != null && result.nonce != null
            && DpopSigner.asksForNonce(result.status, result.body, result.challenge, accessToken != null)
        ) {
            result = send(result.nonce)
        }
        if (result.status !in 200..299) {
            val error = if (body == null) null else runCatching { JSONObject(result.body) }.getOrNull()
            val code = error?.optString("error")
            val message = if (body == null) {
                "HTTP ${result.status}: ${result.body}"
            } else {
                error?.optString("error_description")?.ifBlank { code } ?: "HTTP ${result.status}"
            }
            throw IdenplaneException.ServerError(message, result.status, code)
        }
        result.body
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
            nonce: String,
            options: LoginOptions = LoginOptions(),
            dpopJkt: String? = null,
        ): Uri {
            val params = LinkedHashMap<String, String>()
            params["response_type"]         = "code"
            params["client_id"]             = config.clientId
            params["redirect_uri"]          = config.redirectUri
            params["scope"]                 = config.scopes.joinToString(" ")
            params["state"]                 = state
            params["nonce"]                 = nonce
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
            if (dpopJkt != null) params["dpop_jkt"] = dpopJkt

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
