package com.idenplane.sdk

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Base64
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
class DpopTest {
    private val key = KeyPairGenerator.getInstance("EC").run {
        initialize(ECGenParameterSpec("secp256r1"))
        generateKeyPair()
    }
    private val context: Context get() = RuntimeEnvironment.getApplication()
    private val server = MockWebServer()
    private lateinit var storage: TokenStorage
    private lateinit var config: AuthConfig
    private val tokenUrl: String get() = server.url("/token").toString()
    private val userinfoUrl: String get() = server.url("/userinfo").toString()

    @Before
    fun setUp() {
        server.start()
        storage = TokenStorage(context.getSharedPreferences("dpop-test", Context.MODE_PRIVATE))
        config = AuthConfig(server.url("/").toString(), "acme", "mobile", "com.example.app://callback",
            autoRefresh = false)
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun `signs ES256 proofs with public coordinates ath and a fresh jti`() {
        val token = "Kz~8mXK1EalYznwH-LC-1fBAo.4Ljp~zsPE_NeO.gxU"
        val signer = DpopSigner { key }
        val first = verified(signer.proof("get", "$userinfoUrl?query=value#fragment", token, "api-nonce"))
        val next = verified(DpopSigner { key }.proof("GET", userinfoUrl))
        assertEquals(userinfoUrl, first.claims.getString("htu"))
        assertEquals("GET", first.claims.getString("htm"))
        assertEquals("api-nonce", first.claims.getString("nonce"))
        assertEquals("fUHyO2r2Z3DZ53EsNrWBb0xWXoaNy59IiKCAqksmQEo", first.claims.getString("ath"))
        assertTrue(kotlin.math.abs(first.claims.getLong("iat") - System.currentTimeMillis() / 1_000) < 5)
        assertNotEquals(first.claims.getString("jti"), next.claims.getString("jti"))
        assertEquals(first.thumbprint, next.thumbprint)
        assertEquals(signer.thumbprint(), first.thumbprint)
    }

    @Test
    fun `binds code and refresh proofs to the same persisted key and retries a nonce challenge`() = runTest {
        enqueueDiscovery()
        server.enqueue(response(400, """{"error":"use_dpop_nonce"}""").setHeader("DPoP-Nonce", "as-1"))
        server.enqueue(response(200, tokens()).setHeader("DPoP-Nonce", "as-2"))
        storage.saveLoginTransaction("state", "verifier", "oidc-nonce")
        val client = client()
        val jkt = DpopSigner { key }.thumbprint()
        val authorization = IdenplaneClient.buildAuthorizationUri(
            server.url("/authorize").toString(), config, "state", "challenge", nonce = "oidc-nonce", dpopJkt = jkt,
        )
        assertEquals("oidc-nonce", authorization.getQueryParameter("nonce"))
        val callback = Intent().apply { data = Uri.parse("${config.redirectUri}?code=code&state=state") }
        assertTrue(client.handleRedirectIntent(callback))
        assertEquals("refresh", storage.refreshToken)

        takeRequest() // discovery
        val firstRequest = takeRequest()
        val retryRequest = takeRequest()
        val first = verified(firstRequest.getHeader("DPoP")!!)
        val retry = verified(retryRequest.getHeader("DPoP")!!)
        assertEquals("POST", first.claims.getString("htm"))
        assertEquals(tokenUrl, first.claims.getString("htu"))
        assertNull(first.claims.opt("ath"))
        assertNull(first.claims.opt("nonce"))
        assertEquals("as-1", retry.claims.getString("nonce"))
        assertNotEquals(first.claims.getString("jti"), retry.claims.getString("jti"))
        assertEquals(authorization.getQueryParameter("dpop_jkt"), retry.thumbprint)
        val form = firstRequest.body.readUtf8()
        assertTrue(form.contains("grant_type=authorization_code"))
        assertEquals(form, retryRequest.body.readUtf8())

        server.enqueue(response(200, tokens()))
        client.refreshToken()
        val next = verified(takeRequest().getHeader("DPoP")!!)
        assertEquals("as-2", next.claims.getString("nonce"))

        client.destroy()
        enqueueDiscovery()
        server.enqueue(response(200, tokens()))
        client().also { restarted ->
            restarted.refreshToken()
            restarted.destroy()
        }
        takeRequest() // discovery
        val refresh = takeRequest()
        assertTrue(refresh.body.readUtf8().contains("grant_type=refresh_token"))
        assertEquals(jkt, verified(refresh.getHeader("DPoP")!!).thumbprint)
    }

    @Test
    fun `userinfo uses DPoP with ath and a resource nonce for a bound token`() = runTest {
        val client = client()
        val token = accessToken(DpopSigner { key }.thumbprint())
        storage.accessToken = token
        enqueueDiscovery()
        server.enqueue(response(401, "{}")
            .setHeader("WWW-Authenticate", "DPoP error=\"use_dpop_nonce\"")
            .setHeader("DPoP-Nonce", "resource-1"))
        server.enqueue(response(200, """{"sub":"user"}"""))
        assertEquals("user", client.getUserInfo().sub)

        takeRequest()
        val first = takeRequest()
        val retry = takeRequest()
        assertEquals("DPoP $token", retry.getHeader("Authorization"))
        assertNull(verified(first.getHeader("DPoP")!!).claims.opt("nonce"))
        val proof = verified(retry.getHeader("DPoP")!!)
        assertEquals("resource-1", proof.claims.getString("nonce"))
        assertEquals(PKCEHelper.generateCodeChallenge(token), proof.claims.getString("ath"))

        val custom = verified(client.createDpopProof("GET", "https://api.example/orders", token, "api-1")!!)
        assertEquals("api-1", custom.claims.getString("nonce"))

        val bearer = accessToken()
        storage.accessToken = bearer
        server.enqueue(response(200, """{"sub":"user"}"""))
        client.getUserInfo()
        val request = takeRequest()
        assertEquals("Bearer $bearer", request.getHeader("Authorization"))
        assertNull(request.getHeader("DPoP"))
        client.destroy()
    }

    @Test
    fun `does not retry unrelated errors or a second nonce challenge`() = runTest {
        enqueueDiscovery()
        storage.refreshToken = "refresh"
        val client = client()
        server.enqueue(response(400, """{"error":"invalid_grant"}""").setHeader("DPoP-Nonce", "as-1"))
        try {
            client.refreshToken()
            fail("Expected ServerError")
        } catch (_: IdenplaneException.ServerError) {
            assertEquals(2, server.requestCount)
        }

        storage.refreshToken = "refresh"
        repeat(2) {
            server.enqueue(response(400, """{"error":"use_dpop_nonce"}""").setHeader("DPoP-Nonce", "as-2"))
        }
        try {
            client.refreshToken()
            fail("Expected ServerError")
        } catch (_: IdenplaneException.ServerError) {
            assertEquals(4, server.requestCount)
        }
        client.destroy()
    }

    @Test
    fun `default configuration never loads a key or sends a proof`() = runTest {
        val client = IdenplaneClient(context, config, storage) { error("DPoP disabled") }
        storage.refreshToken = "refresh"
        enqueueDiscovery()
        server.enqueue(response(200, tokens()))
        client.refreshToken()
        takeRequest()
        assertNull(takeRequest().getHeader("DPoP"))
        assertNull(client.createDpopProof("GET", userinfoUrl, "access"))
        client.destroy()
    }

    private fun client() = IdenplaneClient(context, config, storage, dpop = true) { key }

    private fun enqueueDiscovery() {
        server.enqueue(response(200, """
            {"issuer":"${config.serverUrl}","authorization_endpoint":"${server.url("/authorize")}",
             "token_endpoint":"$tokenUrl","userinfo_endpoint":"$userinfoUrl","jwks_uri":"${server.url("/keys")}"}
        """.trimIndent()))
    }

    private fun response(status: Int, body: String) = MockResponse().setResponseCode(status).setBody(body)

    private fun takeRequest(): RecordedRequest = checkNotNull(server.takeRequest(5, TimeUnit.SECONDS))

    private fun tokens() = """{"access_token":"${accessToken()}","token_type":"DPoP","expires_in":300,
        "refresh_token":"refresh"}"""

    private fun accessToken(jkt: String? = null): String {
        val claims = JSONObject().put("exp", System.currentTimeMillis() / 1_000 + 300)
        if (jkt != null) claims.put("cnf", JSONObject().put("jkt", jkt))
        return "header.${encode(claims.toString().toByteArray())}.signature"
    }

    private data class Verified(val claims: JSONObject, val thumbprint: String)

    private fun verified(proof: String): Verified {
        val (header, claims, signature) = proof.split('.')
        val jose = JSONObject(String(decode(header), Charsets.UTF_8))
        assertEquals("dpop+jwt", jose.getString("typ"))
        assertEquals("ES256", jose.getString("alg"))
        val jwk = jose.getJSONObject("jwk")
        assertEquals(setOf("crv", "kty", "x", "y"), jwk.keys().asSequence().toSet())
        assertEquals("P-256", jwk.getString("crv"))
        assertEquals("EC", jwk.getString("kty"))
        val x = jwk.getString("x")
        val y = jwk.getString("y")
        val point = ECPoint(BigInteger(1, decode(x)), BigInteger(1, decode(y)))
        val params = AlgorithmParameters.getInstance("EC").apply { init(ECGenParameterSpec("secp256r1")) }
        val publicKey = KeyFactory.getInstance("EC").generatePublic(
            ECPublicKeySpec(point, params.getParameterSpec(ECParameterSpec::class.java)),
        )
        val raw = decode(signature)
        assertEquals(64, raw.size)
        val r = BigInteger(1, raw.copyOfRange(0, 32)).toByteArray()
        val s = BigInteger(1, raw.copyOfRange(32, 64)).toByteArray()
        val der = byteArrayOf(0x30, (r.size + s.size + 4).toByte(), 0x02, r.size.toByte()) +
            r + byteArrayOf(0x02, s.size.toByte()) + s
        val valid = Signature.getInstance("SHA256withECDSA").run {
            initVerify(publicKey)
            update("$header.$claims".toByteArray(Charsets.US_ASCII))
            verify(der)
        }
        assertTrue(valid)
        val canonical = """{"crv":"P-256","kty":"EC","x":"$x","y":"$y"}"""
        val digest = MessageDigest.getInstance("SHA-256").digest(canonical.toByteArray())
        return Verified(JSONObject(String(decode(claims), Charsets.UTF_8)), encode(digest))
    }

    private fun encode(bytes: ByteArray) =
        Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)

    private fun decode(value: String) = Base64.decode(value, Base64.URL_SAFE)
}
