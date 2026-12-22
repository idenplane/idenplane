package com.idenplane.sdk

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.test.runTest
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import java.util.Base64

/**
 * Exercises [IdenplaneClient] against a real local HTTP server ([TestOidcServer]) and a real
 * (Robolectric-backed) [TokenStorage], via the internal test-only constructor — so this covers
 * actual discovery caching, JSON parsing, and HTTP error handling, not a mock of them.
 *
 * [com.idenplane.sdk.live.LiveServerTest] covers [IdenplaneClient.login] by capturing the
 * Custom Tab intent and driving the hosted pages over HTTP.
 */
@RunWith(RobolectricTestRunner::class)
class IdenplaneClientTest {

    private lateinit var server: TestOidcServer
    private lateinit var client: IdenplaneClient
    private lateinit var storage: TokenStorage
    private val redirectUri = "com.example.app://callback"

    @Before
    fun setUp() {
        server = TestOidcServer()
        val prefs = RuntimeEnvironment.getApplication()
            .getSharedPreferences("client-test-prefs", Context.MODE_PRIVATE)
        storage = TokenStorage(prefs)
        val config = AuthConfig(
            serverUrl = server.baseUrl,
            realm = server.realm,
            clientId = "test-client",
            redirectUri = redirectUri,
            autoRefresh = false,
        )
        client = IdenplaneClient(RuntimeEnvironment.getApplication(), config, storage)
    }

    @After
    fun tearDown() {
        server.close()
    }

    // -------------------------------------------------------------------
    // isAuthenticated / getAccessToken
    // -------------------------------------------------------------------

    @Test
    fun `isAuthenticated is false when no token is stored`() {
        assertFalse(client.isAuthenticated)
    }

    @Test
    fun `isAuthenticated is true for a non-expired token`() {
        storage.accessToken = fakeJwt(expiresInSeconds = 300)
        assertTrue(client.isAuthenticated)
    }

    @Test
    fun `isAuthenticated is false for an expired token`() {
        storage.accessToken = fakeJwt(expiresInSeconds = -300)
        assertFalse(client.isAuthenticated)
    }

    @Test
    fun `getAccessToken returns null when nothing is stored`() {
        assertNull(client.getAccessToken())
    }

    @Test
    fun `getAccessToken returns null for an expired token`() {
        storage.accessToken = fakeJwt(expiresInSeconds = -300)
        assertNull(client.getAccessToken())
    }

    @Test
    fun `getAccessToken returns the token when valid`() {
        val token = fakeJwt(expiresInSeconds = 300)
        storage.accessToken = token
        assertEquals(token, client.getAccessToken())
    }

    @Test
    fun `login stores and sends a fresh nonce independent of state on every request`() = runTest {
        val activity = Robolectric.buildActivity(FragmentActivity::class.java).setup().get()
        suspend fun loginNonce(): String {
            client.login(activity)
            val uri = checkNotNull(shadowOf(activity).nextStartedActivity?.data)
            val nonce = uri.getQueryParameters("nonce").single()
            assertTrue(nonce.matches(Regex("[A-Za-z0-9_-]{22,}")))
            assertNotEquals(uri.getQueryParameter("state"), nonce)
            assertEquals(nonce, storage.authNonce)
            return nonce
        }

        val first = loginNonce()
        assertNotEquals(first, loginNonce())
    }

    // -------------------------------------------------------------------
    // handleRedirectIntent
    // -------------------------------------------------------------------

    @Test
    fun `handleRedirectIntent returns false for an intent with no data`() = runTest {
        assertFalse(client.handleRedirectIntent(Intent()))
    }

    @Test
    fun `handleRedirectIntent returns false for a URI that does not match the redirect base`() = runTest {
        val intent = Intent().apply {
            data = Uri.parse("com.example.app://callback.evil.com?code=abc&state=xyz")
        }
        assertFalse(client.handleRedirectIntent(intent))
    }

    @Test
    fun `handleRedirectIntent throws CallbackError when the callback carries an error`() = runTest {
        val intent = Intent().apply {
            data = Uri.parse("$redirectUri?error=access_denied&error_description=User+cancelled")
        }
        try {
            client.handleRedirectIntent(intent)
            fail("Expected CallbackError")
        } catch (e: IdenplaneException.CallbackError) {
            assertEquals("User cancelled", e.message)
        }
    }

    @Test
    fun `handleRedirectIntent throws CallbackError when the authorization code is missing`() = runTest {
        val intent = Intent().apply { data = Uri.parse("$redirectUri?state=xyz") }
        try {
            client.handleRedirectIntent(intent)
            fail("Expected CallbackError")
        } catch (e: IdenplaneException.CallbackError) {
            assertTrue(e.message!!.contains("Missing authorization code"))
        }
    }

    @Test
    fun `handleRedirectIntent throws StateMismatch when the returned state does not match`() = runTest {
        storage.authState = "expected-state"
        storage.pkceVerifier = "verifier"
        val intent = Intent().apply { data = Uri.parse("$redirectUri?code=abc&state=wrong-state") }

        try {
            client.handleRedirectIntent(intent)
            fail("Expected StateMismatch")
        } catch (e: IdenplaneException.StateMismatch) {
            // expected
        }
    }

    @Test
    fun `handleRedirectIntent throws PkceVerifierMissing when no verifier was stored`() = runTest {
        storage.authState = "expected-state"
        val intent = Intent().apply { data = Uri.parse("$redirectUri?code=abc&state=expected-state") }

        try {
            client.handleRedirectIntent(intent)
            fail("Expected PkceVerifierMissing")
        } catch (e: IdenplaneException.PkceVerifierMissing) {
            // expected
        }
    }

    @Test
    fun `handleRedirectIntent stores tokens when the ID token nonce matches`() = runTest {
        storage.saveLoginTransaction("expected-state", "verifier-123", "expected-nonce")
        val idToken = fakeJwt(300, nonce = "expected-nonce")
        server.tokenBody = tokensWithIdToken(idToken)
        val intent = Intent().apply { data = Uri.parse("$redirectUri?code=auth-code-1&state=expected-state") }

        val handled = client.handleRedirectIntent(intent)

        assertTrue(handled)
        assertEquals("at-new", storage.accessToken)
        assertEquals("rt-new", storage.refreshToken)
        assertEquals(idToken, storage.idToken)
        assertNull("PKCE verifier must be cleared after use", storage.pkceVerifier)
        assertNull("Auth state must be cleared after use", storage.authState)
        assertNull("Nonce must be cleared after use", storage.authNonce)
        val requestBody = server.tokenRequestBodies.single()
        assertTrue(requestBody.contains("code=auth-code-1"))
        assertTrue(requestBody.contains("code_verifier=verifier-123"))
        assertTrue(requestBody.contains("grant_type=authorization_code"))
    }

    @Test
    fun `handleRedirectIntent rejects an ID token without a nonce`() = runTest {
        assertNonceMismatch(fakeJwt(300))
    }

    @Test
    fun `handleRedirectIntent rejects an ID token from another login`() = runTest {
        assertNonceMismatch(fakeJwt(300, nonce = "other-login"))
    }

    @Test
    fun `handleRedirectIntent rejects a malformed ID token`() = runTest {
        assertNonceMismatch("not-a-jwt")
    }

    @Test
    fun `handleRedirectIntent rejects an ID token when both the pending login and token lack a nonce`() = runTest {
        assertNonceMismatch(fakeJwt(300), storedNonce = null)
    }

    private suspend fun assertNonceMismatch(idToken: String, storedNonce: String? = "expected-nonce") {
        storage.authState = "expected-state"
        storage.pkceVerifier = "verifier-123"
        storage.authNonce = storedNonce
        server.tokenBody = tokensWithIdToken(idToken)
        val intent = Intent().apply { data = Uri.parse("$redirectUri?code=abc&state=expected-state") }

        try {
            client.handleRedirectIntent(intent)
            fail("Expected CallbackError")
        } catch (e: IdenplaneException.CallbackError) {
            assertEquals("ID token nonce mismatch", e.message)
        }

        assertEquals(1, server.tokenRequestBodies.size)
        assertNull(storage.accessToken)
        assertNull(storage.refreshToken)
        assertNull(storage.idToken)
        assertFalse(client.authState.value)
        assertNull(storage.pkceVerifier)
        assertNull(storage.authState)
        assertNull(storage.authNonce)
    }

    // -------------------------------------------------------------------
    // refreshToken
    // -------------------------------------------------------------------

    @Test
    fun `refreshToken throws NoRefreshToken when nothing is stored`() = runTest {
        try {
            client.refreshToken()
            fail("Expected NoRefreshToken")
        } catch (e: IdenplaneException.NoRefreshToken) {
            // expected
        }
    }

    @Test
    fun `refreshToken stores the new tokens on success`() = runTest {
        storage.refreshToken = "old-refresh-token"
        server.tokenBody = """{"access_token":"at-refreshed","token_type":"Bearer","expires_in":300}"""

        client.refreshToken()

        assertEquals("at-refreshed", storage.accessToken)
        assertTrue(server.tokenRequestBodies.single().contains("grant_type=refresh_token"))
    }

    @Test
    fun `refreshToken accepts an ID token without a nonce and leaves a pending login alone`() = runTest {
        storage.refreshToken = "old-refresh-token"
        storage.saveLoginTransaction("state", "verifier", "pending-nonce")
        val idToken = fakeJwt(300)
        server.tokenBody = tokensWithIdToken(idToken)

        client.refreshToken()

        assertEquals(idToken, storage.idToken)
        assertEquals("pending-nonce", storage.authNonce)
    }

    @Test
    fun `concurrent callers share a single refresh grant`() = runTest {
        storage.refreshToken = "old-refresh-token"
        server.tokenBody = """{"access_token":"at-new","token_type":"Bearer","expires_in":300,"refresh_token":"rt-new"}"""
        server.tokenBodyDelayMs = 200

        List(2) { async(start = CoroutineStart.UNDISPATCHED) { client.refreshToken() } }.awaitAll()

        assertEquals(1, server.tokenRequestBodies.size)
        assertEquals("rt-new", storage.refreshToken)
    }

    @Test
    fun `refresh after destroy fails with a client destroyed error`() = runTest {
        client.destroy()

        try {
            client.refreshToken()
            fail("Expected ClientDestroyed")
        } catch (e: IdenplaneException.ClientDestroyed) {
            assertTrue(server.tokenRequestBodies.isEmpty())
        }
    }

    @Test
    fun `cancelling the first waiter leaves the refresh running for the second`() = runTest {
        storage.refreshToken = "old-refresh-token"
        server.tokenBody = """{"access_token":"at-new","token_type":"Bearer","expires_in":300,"refresh_token":"rt-new"}"""
        server.tokenBodyDelayMs = 200

        val first = async(start = CoroutineStart.UNDISPATCHED) { client.refreshToken() }
        val second = async(start = CoroutineStart.UNDISPATCHED) { client.refreshToken() }
        first.cancelAndJoin()
        second.await()

        assertEquals(1, server.tokenRequestBodies.size)
        assertEquals("rt-new", storage.refreshToken)
    }

    @Test
    fun `refreshToken clears storage when the server rejects with invalid_grant`() = runTest {
        storage.accessToken = "stale-access-token"
        storage.refreshToken = "revoked-refresh-token"
        server.tokenStatus = 400
        server.tokenBody = """{"error":"invalid_grant","error_description":"Invalid or expired refresh token"}"""

        try {
            client.refreshToken()
            fail("Expected ServerError")
        } catch (e: IdenplaneException.ServerError) {
            assertEquals("Invalid or expired refresh token", e.message)
        }

        assertNull("Access token must be cleared after a definitive 4xx rejection", storage.accessToken)
        assertNull("Refresh token must be cleared after a definitive 4xx rejection", storage.refreshToken)
    }

    @Test
    fun `refreshToken preserves storage on a 5xx server error`() = runTest {
        storage.accessToken = "still-valid-access-token"
        storage.refreshToken = "still-valid-refresh-token"
        server.tokenStatus = 500
        server.tokenBody = """{"error":"internal_error"}"""

        try {
            client.refreshToken()
            fail("Expected ServerError")
        } catch (e: IdenplaneException.ServerError) {
            // expected
        }

        assertEquals(
            "A transient 5xx must not clear tokens that may still be valid",
            "still-valid-access-token", storage.accessToken,
        )
        assertEquals("still-valid-refresh-token", storage.refreshToken)
    }

    // -------------------------------------------------------------------
    // getUserInfo
    // -------------------------------------------------------------------

    @Test
    fun `getUserInfo throws NotAuthenticated without a valid access token`() = runTest {
        try {
            client.getUserInfo()
            fail("Expected NotAuthenticated")
        } catch (e: IdenplaneException.NotAuthenticated) {
            // expected
        }
    }

    @Test
    fun `getUserInfo sends the bearer token and parses the response`() = runTest {
        storage.accessToken = fakeJwt(expiresInSeconds = 300)
        server.userInfoBody = """{"sub":"user-42","preferred_username":"ada","email":"ada@example.com"}"""

        val user = client.getUserInfo()

        assertEquals("user-42", user.sub)
        assertEquals("ada", user.preferredUsername)
        assertEquals("ada@example.com", user.email)
        assertNotNull(server.lastUserInfoAuthHeader)
        assertTrue(server.lastUserInfoAuthHeader!!.startsWith("Bearer "))
    }

    // -------------------------------------------------------------------
    // logout
    // -------------------------------------------------------------------

    @Test
    fun `logout clears storage even with no refresh token`() = runTest {
        storage.accessToken = fakeJwt(expiresInSeconds = 300)

        client.logout()

        assertNull(storage.accessToken)
    }

    @Test
    fun `logout clears storage after notifying the end-session endpoint`() = runTest {
        storage.accessToken = fakeJwt(expiresInSeconds = 300)
        storage.refreshToken = "rt-to-revoke"

        client.logout()

        assertNull(storage.accessToken)
        assertNull(storage.refreshToken)
    }

    @Test
    fun `logout launches a Custom Tab when an activity and idToken are both available`() = runTest {
        storage.accessToken = fakeJwt(expiresInSeconds = 300)
        storage.idToken = "stored-id-token"
        val activity = Robolectric.buildActivity(FragmentActivity::class.java).setup().get()

        client.logout(activity)

        assertNotNull(
            "Expected logout(activity) to start a Custom Tab activity to clear the browser session",
            shadowOf(activity).nextStartedActivity,
        )
    }

    @Test
    fun `logout does not launch a Custom Tab without a stored idToken`() = runTest {
        storage.accessToken = fakeJwt(expiresInSeconds = 300)
        val activity = Robolectric.buildActivity(FragmentActivity::class.java).setup().get()

        client.logout(activity)

        assertNull(
            "Without an idToken the server can't honor id_token_hint, so no Custom Tab should launch",
            shadowOf(activity).nextStartedActivity,
        )
    }

    @Test
    fun `buildEndSessionUri appends only id_token_hint`() {
        val uri = IdenplaneClient.buildEndSessionUri(
            endSessionEndpoint = "https://auth.example.com/realms/test/protocol/openid-connect/logout",
            idToken = "the-id-token",
        )

        assertEquals("the-id-token", uri.getQueryParameter("id_token_hint"))
        assertNull(
            "post_logout_redirect_uri is deliberately omitted — see logout()'s doc comment",
            uri.getQueryParameter("post_logout_redirect_uri"),
        )
        assertNull(uri.getQueryParameter("client_id"))
    }

    // -------------------------------------------------------------------
    // buildAuthorizationUri (login options)
    // -------------------------------------------------------------------

    private val authEndpoint = "https://auth.example.com/realms/test/protocol/openid-connect/auth"
    private val authConfig = AuthConfig(
        serverUrl = "https://auth.example.com",
        realm = "test",
        clientId = "test-client",
        redirectUri = redirectUri,
    )

    @Test
    fun `buildAuthorizationUri sends only the fixed parameters by default`() {
        val uri = IdenplaneClient.buildAuthorizationUri(
            authEndpoint, authConfig, "the-state", "the-challenge", nonce = "the-nonce",
        )

        assertEquals(
            setOf("response_type", "client_id", "redirect_uri", "scope", "state", "nonce",
                "code_challenge", "code_challenge_method"),
            uri.queryParameterNames,
        )
        assertEquals("code", uri.getQueryParameter("response_type"))
        assertEquals("openid profile email", uri.getQueryParameter("scope"))
        assertEquals("the-nonce", uri.getQueryParameter("nonce"))
        assertEquals("the-challenge", uri.getQueryParameter("code_challenge"))
        assertEquals("S256", uri.getQueryParameter("code_challenge_method"))
    }

    @Test
    fun `buildAuthorizationUri adds the login options`() {
        val uri = IdenplaneClient.buildAuthorizationUri(
            authEndpoint, authConfig, "s", "c", "n",
            LoginOptions(
                uiLocales = listOf("ar", "en"),
                loginHint = "alice@example.com",
                prompt = "login",
                acrValues = listOf("mfa", "phr"),
                idpHint = "google",
                extraParams = mapOf("max_age" to "300", "ui_locales" to "de"),
            ),
        )

        assertEquals("ar en", uri.getQueryParameter("ui_locales"))
        assertEquals("alice@example.com", uri.getQueryParameter("login_hint"))
        assertEquals("login", uri.getQueryParameter("prompt"))
        assertEquals("mfa phr", uri.getQueryParameter("acr_values"))
        assertEquals("google", uri.getQueryParameter("kc_idp_hint"))
        assertEquals("300", uri.getQueryParameter("max_age"))
        assertEquals("named options win over extraParams", 1, uri.getQueryParameters("ui_locales").size)
    }

    @Test
    fun `buildAuthorizationUri uses the configured uiLocales unless the login overrides them`() {
        val config = authConfig.copy(uiLocales = listOf("fr"))

        assertEquals("fr", IdenplaneClient.buildAuthorizationUri(authEndpoint, config, "s", "c", "n")
            .getQueryParameter("ui_locales"))
        assertEquals("ar", IdenplaneClient.buildAuthorizationUri(authEndpoint, config, "s", "c", "n",
            LoginOptions(uiLocales = listOf("ar"))).getQueryParameter("ui_locales"))
    }

    @Test
    fun `LoginOptions refuses every protected parameter in extraParams`() {
        assertTrue("nonce" in LoginOptions.PROTECTED_PARAMS)
        for (key in LoginOptions.PROTECTED_PARAMS) {
            try {
                LoginOptions(extraParams = mapOf(key to "attacker"))
                fail("extraParams.$key should be refused")
            } catch (e: IllegalArgumentException) {
                assertTrue(e.message!!.contains("extraParams cannot set \"$key\""))
            }
        }
    }

    // -------------------------------------------------------------------
    // authState
    // -------------------------------------------------------------------

    @Test
    fun `authState starts false when no token is stored`() {
        assertFalse(client.authState.value)
    }

    @Test
    fun `authState starts true when a valid token is already stored`() {
        val prefs = RuntimeEnvironment.getApplication()
            .getSharedPreferences("client-test-prefs-preauth", Context.MODE_PRIVATE)
        val preAuthedStorage = TokenStorage(prefs)
        preAuthedStorage.accessToken = fakeJwt(expiresInSeconds = 300)
        val config = AuthConfig(
            serverUrl = server.baseUrl,
            realm = server.realm,
            clientId = "test-client",
            redirectUri = redirectUri,
            autoRefresh = false,
        )
        val preAuthedClient = IdenplaneClient(RuntimeEnvironment.getApplication(), config, preAuthedStorage)

        assertTrue(preAuthedClient.authState.value)
    }

    @Test
    fun `authState flips to true after a successful code exchange without an ID token`() = runTest {
        storage.saveLoginTransaction("expected-state", "verifier-123", "expected-nonce")
        server.tokenBody = """{"access_token":"at-new","token_type":"Bearer","expires_in":300}"""
        val intent = Intent().apply { data = Uri.parse("$redirectUri?code=auth-code-1&state=expected-state") }

        assertFalse(client.authState.value)
        client.handleRedirectIntent(intent)
        assertTrue(client.authState.value)
        assertNull(storage.authNonce)
    }

    @Test
    fun `authState flips to false after logout`() = runTest {
        storage.accessToken = fakeJwt(expiresInSeconds = 300)
        client = IdenplaneClient(RuntimeEnvironment.getApplication(), AuthConfig(
            serverUrl = server.baseUrl,
            realm = server.realm,
            clientId = "test-client",
            redirectUri = redirectUri,
            autoRefresh = false,
        ), storage)
        assertTrue(client.authState.value)

        client.logout()

        assertFalse(client.authState.value)
    }

    @Test
    fun `authState flips to false when refresh is rejected with invalid_grant`() = runTest {
        storage.accessToken = fakeJwt(expiresInSeconds = 300)
        storage.refreshToken = "revoked-refresh-token"
        client = IdenplaneClient(RuntimeEnvironment.getApplication(), AuthConfig(
            serverUrl = server.baseUrl,
            realm = server.realm,
            clientId = "test-client",
            redirectUri = redirectUri,
            autoRefresh = false,
        ), storage)
        server.tokenStatus = 400
        server.tokenBody = """{"error":"invalid_grant","error_description":"Token is not active"}"""
        assertTrue(client.authState.value)

        try {
            client.refreshToken()
            fail("Expected ServerError")
        } catch (e: IdenplaneException.ServerError) {
            // expected
        }

        assertFalse(client.authState.value)
    }

    @Test
    fun `authState stays true after a successful refresh`() = runTest {
        storage.refreshToken = "old-refresh-token"
        server.tokenBody = """{"access_token":"at-refreshed","token_type":"Bearer","expires_in":300}"""

        client.refreshToken()

        assertTrue(client.authState.value)
    }

    // -------------------------------------------------------------------
    // Discovery caching
    // -------------------------------------------------------------------

    @Test
    fun `discovery document is fetched once and cached across calls`() = runTest {
        storage.accessToken = fakeJwt(expiresInSeconds = 300)
        server.userInfoBody = """{"sub":"user-1"}"""

        client.getUserInfo()
        client.getUserInfo()

        assertEquals(1, server.discoveryHitCount)
    }

    // -------------------------------------------------------------------
    // Test helpers
    // -------------------------------------------------------------------

    private fun tokensWithIdToken(idToken: String) = """
        {"access_token":"at-new","token_type":"Bearer","expires_in":300,"refresh_token":"rt-new","id_token":"$idToken"}
    """.trimIndent()

    /** Builds an unsigned JWT — IdenplaneClient never verifies signatures locally. */
    private fun fakeJwt(expiresInSeconds: Long, nonce: String? = null): String {
        val header = base64Url("""{"alg":"none","typ":"JWT"}""")
        val exp = System.currentTimeMillis() / 1000L + expiresInSeconds
        val claims = JSONObject().put("exp", exp)
        if (nonce != null) claims.put("nonce", nonce)
        val payload = base64Url(claims.toString())
        return "$header.$payload.sig"
    }

    private fun base64Url(json: String): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(json.toByteArray(Charsets.UTF_8))
}
