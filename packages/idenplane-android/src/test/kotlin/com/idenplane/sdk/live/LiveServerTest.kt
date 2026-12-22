package com.idenplane.sdk.live

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Base64
import androidx.fragment.app.FragmentActivity
import com.idenplane.sdk.IdenplaneClient
import com.idenplane.sdk.IdenplaneException
import com.idenplane.sdk.LoginOptions
import com.idenplane.sdk.PKCEHelper
import com.idenplane.sdk.TokenStorage
import com.idenplane.sdk.User
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import java.security.KeyPairGenerator
import java.security.spec.ECGenParameterSpec

@RunWith(RobolectricTestRunner::class)
class LiveServerTest {
    private lateinit var realm: LiveRealm
    private lateinit var user: User
    private lateinit var activity: FragmentActivity
    private lateinit var client: IdenplaneClient
    private lateinit var storage: TokenStorage
    private val context: Context get() = RuntimeEnvironment.getApplication()

    private fun live(dpop: Boolean = false, test: suspend () -> Unit) {
        val url = System.getenv("IDENPLANE_LIVE_URL").orEmpty().trim().trimEnd('/')
        val key = System.getenv("IDENPLANE_LIVE_ADMIN_KEY").orEmpty()
        val configured = url.isNotBlank() && key.isNotBlank()
        // CI sets IDENPLANE_LIVE_REQUIRED so a missing server fails the job instead of skipping.
        check(configured || System.getenv("IDENPLANE_LIVE_REQUIRED") != "1") { "IDENPLANE_LIVE_REQUIRED is set but the live server env is missing" }
        assumeTrue("Set IDENPLANE_LIVE_URL and IDENPLANE_LIVE_ADMIN_KEY", configured)

        LiveRealm(url, key).use {
            realm = it
            user = realm.provision(dpop)
            // Robolectric has no AndroidKeyStore. Substitute only the preferences and key
            // provider, as in IdenplaneClientTest and DpopTest.
            storage = newStorage(realm.config.realm)
            client = IdenplaneClient(context, realm.config, storage, dpop) {
                KeyPairGenerator.getInstance("EC").run {
                    initialize(ECGenParameterSpec("secp256r1"))
                    generateKeyPair()
                }
            }
            try {
                activity = Robolectric.buildActivity(FragmentActivity::class.java).setup().get()
                runBlocking { test() }
            } finally {
                client.destroy()
            }
        }
    }

    private fun newStorage(name: String) =
        TokenStorage(context.getSharedPreferences(name, Context.MODE_PRIVATE))

    private fun tabUri(): Uri = checkNotNull(shadowOf(activity).nextStartedActivity?.data) {
        "The SDK did not launch a Custom Tab"
    }

    // login() performs discovery, persists the pending request and starts the tab.
    private suspend fun authorize(options: LoginOptions = LoginOptions()): Uri {
        client.login(activity, options)
        val uri = tabUri()
        assertEquals("${realm.issuer}/protocol/openid-connect/auth", uri.buildUpon().clearQuery().build().toString())
        assertEquals("code", uri.getQueryParameter("response_type"))
        assertEquals(realm.config.clientId, uri.getQueryParameter("client_id"))
        assertEquals(realm.config.redirectUri, uri.getQueryParameter("redirect_uri"))
        assertEquals("openid profile email", uri.getQueryParameter("scope"))
        assertFalse(storage.authState.isNullOrBlank())
        assertEquals(storage.authState, uri.getQueryParameter("state"))
        val nonce = uri.getQueryParameter("nonce")
        assertFalse("Missing OIDC nonce", nonce.isNullOrBlank())
        assertEquals(storage.authNonce, nonce)
        val verifier = checkNotNull(storage.pkceVerifier)
        assertTrue(verifier.length in 43..128)
        assertEquals("S256", uri.getQueryParameter("code_challenge_method"))
        assertEquals(PKCEHelper.generateCodeChallenge(verifier), uri.getQueryParameter("code_challenge"))
        assertTrue("Verifier exposed in URL", "code_verifier" !in uri.queryParameterNames)
        return uri
    }

    private suspend fun exchange(callback: Uri) {
        assertEquals(storage.authState, callback.getQueryParameter("state"))
        assertTrue(client.handleRedirectIntent(Intent(Intent.ACTION_VIEW, callback)))
        assertTrue(storage.pkceVerifier == null)
        assertNull(storage.authState)
        assertNull(storage.authNonce)
        assertTrue(client.isAuthenticated)
        assertTrue(client.authState.value)
    }

    @Test
    fun `hosted PKCE login returns an ID token and rotates tokens on refresh`() = live {
        val authorization = authorize()
        assertNull(authorization.getQueryParameter("dpop_jkt"))
        loginAndRefresh(authorization)
    }

    @Test
    fun `DPoP satisfies the server nonce challenge and keeps the same binding through refresh and UserInfo`() =
        live(dpop = true) {
            val authorization = authorize()
            val jkt = authorization.getQueryParameter("dpop_jkt")
            assertTrue("Missing DPoP thumbprint", jkt != null && jkt.matches(Regex("[A-Za-z0-9_-]{43}")))
            loginAndRefresh(authorization)
        }

    private suspend fun loginAndRefresh(authorization: Uri) {
        exchange(realm.signIn(authorization))
        val jkt = authorization.getQueryParameter("dpop_jkt")
        val first = checkSession(jkt)
        assertEquals(authorization.getQueryParameter("nonce"), first.getString("nonce"))
        val access = client.getAccessToken()
        val refresh = storage.refreshToken
        val id = storage.idToken

        client.refreshToken()

        val rotated = checkSession(jkt)
        assertEquals(first.getString("sid"), rotated.getString("sid"))
        assertEquals(first.getLong("auth_time"), rotated.getLong("auth_time"))
        // Don't print live tokens in assertion failures.
        assertTrue("Access token did not change", access != client.getAccessToken())
        assertTrue("Refresh token did not rotate", refresh != storage.refreshToken)
        assertTrue("ID token did not change", id != storage.idToken)
    }

    private suspend fun checkSession(jkt: String?): JSONObject {
        assertTrue(client.isAuthenticated)
        assertTrue(client.authState.value)
        assertFalse(storage.refreshToken.isNullOrBlank())
        val access = claims(checkNotNull(client.getAccessToken()))
        assertEquals(user.sub, access.getString("sub"))
        assertEquals(jkt, access.optJSONObject("cnf")?.getString("jkt"))

        // The SDK stores the ID token without exposing a public claims accessor.
        val id = claims(checkNotNull(storage.idToken))
        assertEquals("ID", id.getString("typ"))
        assertEquals(realm.issuer, id.getString("iss"))
        assertEquals(realm.config.clientId, id.getString("aud"))
        assertEquals(user.sub, id.getString("sub"))
        assertEquals(user.email, id.getString("email"))
        assertEquals(access.getString("sid"), id.getString("sid"))
        assertTrue(id.getLong("exp") > id.getLong("iat"))
        assertEquals(user, client.getUserInfo())
        return id
    }

    private fun claims(jwt: String): JSONObject {
        val parts = jwt.split('.')
        assertEquals(3, parts.size)
        return JSONObject(String(Base64.decode(parts[1], Base64.URL_SAFE), Charsets.UTF_8))
    }

    @Test
    fun `wrong state leaves the login pending and the real code usable`() = live {
        val callback = realm.signIn(authorize())
        val wrong = callback.buildUpon().clearQuery()
            .appendQueryParameter("code", checkNotNull(callback.getQueryParameter("code")))
            .appendQueryParameter("state", "wrong-state")
            .build()
        try {
            client.handleRedirectIntent(Intent(Intent.ACTION_VIEW, wrong))
            fail("Expected StateMismatch")
        } catch (_: IdenplaneException.StateMismatch) {
            assertSignedOut(client, storage)
        }
        exchange(callback)
        assertEquals(user, client.getUserInfo())
    }

    @Test
    fun `prompt none without a session reports the OAuth error from the server`() = live {
        val authorization = authorize(LoginOptions(prompt = "none"))
        assertEquals("none", authorization.getQueryParameter("prompt"))
        val callback = realm.silentCallback(authorization)
        assertEquals(storage.authState, callback.getQueryParameter("state"))
        assertEquals("login_required", callback.getQueryParameter("error"))
        assertNull(callback.getQueryParameter("code"))
        val description = checkNotNull(callback.getQueryParameter("error_description"))
        try {
            client.handleRedirectIntent(Intent(Intent.ACTION_VIEW, callback))
            fail("Expected CallbackError")
        } catch (e: IdenplaneException.CallbackError) {
            assertEquals(description, e.message)
        }
        assertSignedOut(client, storage)
    }

    @Test
    fun `logout revokes the grant and clears the app and browser sessions`() = live {
        exchange(realm.signIn(authorize()))
        val saved = newStorage("snapshot").apply {
            accessToken = storage.accessToken
            refreshToken = storage.refreshToken
            idToken = storage.idToken
        }
        client.logout(activity)
        assertSignedOut(client, storage)
        val endSession = tabUri()
        assertEquals("${realm.issuer}/protocol/openid-connect/logout",
            endSession.buildUpon().clearQuery().build().toString())
        assertEquals(setOf("id_token_hint"), endSession.queryParameterNames)
        assertTrue(checkNotNull(saved.idToken) == endSession.getQueryParameter("id_token_hint"))

        // Prove the SDK's logout POST ended the session before the browser GET can do so.
        val stale = IdenplaneClient(context, realm.config, saved)
        try {
            assertTrue(stale.isAuthenticated)
            stale.refreshToken()
            fail("The server accepted a refresh token after logout")
        } catch (e: IdenplaneException.ServerError) {
            assertEquals("Invalid or expired refresh token", e.message)
            assertSignedOut(stale, saved)
        } finally {
            stale.destroy()
        }
        realm.signOut(endSession)
    }

    private fun assertSignedOut(app: IdenplaneClient, tokens: TokenStorage) {
        assertFalse(app.isAuthenticated)
        assertFalse(app.authState.value)
        assertTrue(app.getAccessToken() == null)
        assertTrue(tokens.accessToken == null)
        assertTrue(tokens.refreshToken == null)
        assertTrue(tokens.idToken == null)
    }
}
