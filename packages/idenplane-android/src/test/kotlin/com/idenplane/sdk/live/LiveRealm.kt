package com.idenplane.sdk.live

import android.net.Uri
import com.idenplane.sdk.AuthConfig
import com.idenplane.sdk.User
import okhttp3.FormBody
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import org.jsoup.Jsoup
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import java.io.Closeable
import java.net.URI
import java.util.UUID

/** One disposable realm and one hosted browser session. The SDK does its own OIDC requests. */
internal class LiveRealm(baseUrl: String, private val adminKey: String) : Closeable {
    private val name = "android-" + UUID.randomUUID()
    private val adminPath = "/admin/realms/$name"
    private val username = "user-$name"
    private val password = "Test-42!" + UUID.randomUUID()
    private val http = OkHttpClient.Builder().followRedirects(false).build()
    private val cookies = mutableMapOf<String, String>()
    private var created = false

    val issuer = "$baseUrl/realms/$name"
    val config = AuthConfig(
        serverUrl = baseUrl,
        realm = name,
        clientId = "app-$name",
        redirectUri = "com.idenplane.sdk.live://callback",
        autoRefresh = false,
    )

    fun provision(dpop: Boolean): User {
        admin("/admin/realms", JSONObject().put("name", name).put("dpopNonceRequired", dpop))
        created = true
        admin("$adminPath/clients", JSONObject()
            .put("clientId", config.clientId)
            .put("clientType", "PUBLIC")
            .put("grantTypes", JSONArray().put("authorization_code").put("refresh_token"))
            .put("redirectUris", JSONArray().put(config.redirectUri))
            .put("requireDpopBoundTokens", dpop))
        val email = "$username@example.com"
        val user = admin("$adminPath/users", JSONObject()
            .put("username", username)
            .put("password", password)
            .put("email", email)
            .put("emailVerified", true)
            .put("firstName", "Zoë")
            .put("lastName", "Rivera"))
        val id = JSONObject(user).getString("id")
        check(id.isNotBlank())
        return User(
            sub = id, preferredUsername = username, name = "Zoë Rivera",
            givenName = "Zoë", familyName = "Rivera", email = email, emailVerified = true,
        )
    }

    private fun admin(path: String, body: JSONObject? = null): String {
        val request = Request.Builder().url(config.serverUrl + path).header("x-admin-api-key", adminKey)
        if (body == null) request.delete()
        else request.post(body.toString().toRequestBody("application/json".toMediaType()))
        return http.newCall(request.build()).execute().use {
            check(it.isSuccessful) { "${it.request.method} $path returned HTTP ${it.code}" }
            it.body?.string().orEmpty()
        }
    }

    override fun close() {
        try {
            // Deleting the realm also removes its client, user and sessions.
            if (created) admin(adminPath)
        } finally {
            http.connectionPool.evictAll()
            http.dispatcher.executorService.shutdown()
        }
    }

    // The server sets Secure cookies even on HTTP localhost. Carry them only between
    // this realm's pages, and never follow a redirect to the application.
    private fun visit(url: String, body: FormBody? = null): Response {
        check(url.startsWith("$issuer/")) { "Unexpected hosted page outside the test realm" }
        val request = Request.Builder().url(url)
        if (body != null) request.post(body)
        if (cookies.isNotEmpty()) {
            request.header("Cookie", cookies.entries.joinToString("; ") { "${it.key}=${it.value}" })
        }
        return http.newCall(request.build()).execute().also { response ->
            for (header in response.headers("Set-Cookie")) {
                val pair = header.substringBefore(';')
                val key = pair.substringBefore('=')
                val value = pair.substringAfter('=')
                if (value.isEmpty()) cookies.remove(key) else cookies[key] = value
            }
        }
    }

    private fun redirect(url: String, expected: String, body: FormBody? = null): Uri =
        visit(url, body).use { response ->
            assertEquals("Redirect from ${response.request.url.encodedPath}", 302, response.code)
            val location = checkNotNull(response.header("Location")) { "Redirect without Location" }
            val target = Uri.parse(URI(url).resolve(location).toString())
            assertEquals(expected, target.buildUpon().clearQuery().build().toString())
            target
        }

    fun signIn(authorization: Uri): Uri {
        val login = "$issuer/login"
        val page = redirect(authorization.toString(), login)
        val form = visit(page.toString()).use { response ->
            assertEquals("GET login form", 200, response.code)
            val html = checkNotNull(response.body).string()
            checkNotNull(Jsoup.parse(html, page.toString()).selectFirst("form#login-form")) {
                "Hosted login page is missing #login-form"
            }
        }
        assertEquals("POST", form.attr("method").uppercase())
        assertEquals(login, form.absUrl("action"))
        check(form.selectFirst("input[name=username]") != null)
        check(form.selectFirst("input[name=password]") != null)
        val hidden = form.select("input[type=hidden][name]").groupBy({ it.attr("name") }, { it.attr("value") })
        for (key in authorization.queryParameterNames) {
            assertEquals("Hidden $key", authorization.getQueryParameters(key), hidden[key])
        }
        val csrf = hidden["_csrf"]?.single()
        assertTrue("Missing CSRF token or matching cookie",
            !csrf.isNullOrBlank() && csrf == cookies["XSRF-TOKEN-$name"])

        val fields = FormBody.Builder().add("username", username).add("password", password)
        for ((key, values) in hidden) {
            for (value in values) fields.add(key, value)
        }
        val callback = redirect(login, config.redirectUri, fields.build())
        assertNull(callback.getQueryParameter("error"))
        assertFalse(callback.getQueryParameter("code").isNullOrBlank())
        return callback
    }

    fun silentCallback(authorization: Uri): Uri = redirect(authorization.toString(), config.redirectUri)

    fun signOut(url: Uri) {
        assertTrue(cookies.containsKey("IDENPLANE_SESSION"))
        visit(url.toString()).use { assertEquals("GET end session", 204, it.code) }
        assertFalse(cookies.containsKey("IDENPLANE_SESSION"))
    }
}
