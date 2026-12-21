package com.idenplane.sdk

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

// ---------------------------------------------------------------------------
// AuthConfig
// ---------------------------------------------------------------------------

/**
 * Configuration for creating an [IdenplaneClient] instance.
 *
 * @param serverUrl   Base URL of the Idenplane server, e.g. "https://auth.example.com"
 * @param realm       Realm name to authenticate against
 * @param clientId    OAuth 2.0 client ID (must be a PUBLIC client in Idenplane)
 * @param redirectUri Custom scheme redirect URI, e.g. "com.example.app://callback"
 * @param scopes      OAuth 2.0 scopes to request (default: openid, profile, email)
 * @param autoRefresh Automatically refresh tokens before expiry (default: true)
 * @param refreshBuffer Seconds before expiry at which to trigger a refresh (default: 30)
 * @param uiLocales   Language(s) of the hosted login page, sent as `ui_locales` on every
 *                    [IdenplaneClient.login], e.g. `listOf("ar")` (default: none, the server
 *                    decides). [LoginOptions.uiLocales] wins.
 */
data class AuthConfig(
    val serverUrl: String,
    val realm: String,
    val clientId: String,
    val redirectUri: String,
    val scopes: List<String> = listOf("openid", "profile", "email"),
    val autoRefresh: Boolean = true,
    val refreshBuffer: Int = 30,
    val uiLocales: List<String> = emptyList(),
) {
    /** The OIDC discovery URL for this realm. */
    val discoveryUrl: String
        get() = "${serverUrl.trimEnd('/')}/realms/$realm/.well-known/openid-configuration"
}

// ---------------------------------------------------------------------------
// LoginOptions
// ---------------------------------------------------------------------------

/**
 * Optional parameters of the authorization request, for [IdenplaneClient.login].
 * Each is sent only when set.
 *
 * ```kotlin
 * // Open the login page in the app's language
 * authMe.login(activity, LoginOptions(uiLocales = listOf(Locale.getDefault().toLanguageTag())))
 * ```
 *
 * @param uiLocales   Language(s) of the login page, sent as space-separated `ui_locales`
 *                    (most preferred first), e.g. `listOf("fr-CA", "fr")`.
 * @param loginHint   Prefills the username or email (`login_hint`).
 * @param prompt      `prompt`: "login", "consent", "select_account" or "none".
 * @param acrValues   Requested authentication context classes (`acr_values`).
 * @param idpHint     Alias of an identity provider to go to directly (`kc_idp_hint`).
 * @param extraParams Any other authorization request parameter. The named options win over an
 *                    entry of the same name. The parameters the SDK sets itself
 *                    ([PROTECTED_PARAMS]) are refused with an [IllegalArgumentException].
 */
data class LoginOptions(
    val uiLocales: List<String>? = null,
    val loginHint: String? = null,
    val prompt: String? = null,
    val acrValues: List<String>? = null,
    val idpHint: String? = null,
    val extraParams: Map<String, String> = emptyMap(),
) {
    init {
        for (key in extraParams.keys) {
            require(key !in PROTECTED_PARAMS) {
                "extraParams cannot set \"$key\"; the SDK sets it itself" +
                    (if (key == "scope") " (use AuthConfig.scopes instead)" else "") + "."
            }
        }
    }

    companion object {
        /** Authorization request parameters the SDK sets itself; [extraParams] cannot set them. */
        val PROTECTED_PARAMS: Set<String> = setOf(
            "client_id", "redirect_uri", "response_type", "state", "nonce",
            "code_challenge", "code_challenge_method", "scope",
        )
    }
}

// ---------------------------------------------------------------------------
// TokenResponse
// ---------------------------------------------------------------------------

/** Raw token response from the token endpoint. */
@Serializable
data class TokenResponse(
    @SerialName("access_token")  val accessToken: String,
    @SerialName("token_type")    val tokenType: String,
    @SerialName("expires_in")    val expiresIn: Int,
    @SerialName("refresh_token") val refreshToken: String? = null,
    @SerialName("id_token")      val idToken: String? = null,
    @SerialName("scope")         val scope: String? = null,
)

// ---------------------------------------------------------------------------
// User
// ---------------------------------------------------------------------------

/** User information returned by the userinfo endpoint. */
@Serializable
data class User(
    val sub: String,
    @SerialName("preferred_username") val preferredUsername: String? = null,
    val name: String? = null,
    @SerialName("given_name")    val givenName: String? = null,
    @SerialName("family_name")   val familyName: String? = null,
    val email: String? = null,
    @SerialName("email_verified") val emailVerified: Boolean? = null,
)

// ---------------------------------------------------------------------------
// OIDCConfiguration (internal)
// ---------------------------------------------------------------------------

@Serializable
internal data class OIDCConfiguration(
    val issuer: String,
    @SerialName("authorization_endpoint") val authorizationEndpoint: String,
    @SerialName("token_endpoint")         val tokenEndpoint: String,
    @SerialName("userinfo_endpoint")      val userinfoEndpoint: String,
    @SerialName("jwks_uri")               val jwksUri: String,
    @SerialName("end_session_endpoint")   val endSessionEndpoint: String? = null,
)

// ---------------------------------------------------------------------------
// IdenplaneException
// ---------------------------------------------------------------------------

/** Sealed hierarchy of exceptions thrown by the Idenplane Android SDK. */
sealed class IdenplaneException(message: String, cause: Throwable? = null) :
    Exception(message, cause) {

    /** User is not currently authenticated. */
    class NotAuthenticated : IdenplaneException("User is not authenticated")

    /** The stored access token has expired and no refresh token is available. */
    class TokenExpired : IdenplaneException("Access token has expired")

    /** No refresh token is available in storage. */
    class NoRefreshToken : IdenplaneException("No refresh token available")

    /** The client has already been destroyed. */
    class ClientDestroyed : IdenplaneException("Idenplane client has been destroyed")

    /** The redirect URI registered in the app does not match the config. */
    class InvalidRedirectUri(uri: String) :
        IdenplaneException("Invalid redirect URI: $uri")

    /** The OAuth state parameter did not match — possible CSRF. */
    class StateMismatch : IdenplaneException("State mismatch — possible CSRF attack")

    /** The PKCE code verifier is missing from storage. */
    class PkceVerifierMissing : IdenplaneException("PKCE code verifier is missing")

    /** A network or HTTP error occurred. */
    class NetworkError(message: String, cause: Throwable? = null) :
        IdenplaneException(message, cause)

    /** The Idenplane server returned an error response. */
    class ServerError internal constructor(
        message: String,
        internal val httpStatus: Int?,
        internal val oauthError: String?,
    ) : IdenplaneException(message) {
        constructor(message: String) : this(message, null, null)
    }

    /** The authorization callback contained an error. */
    class CallbackError(message: String) : IdenplaneException(message)

    /** Failed to fetch or parse the OIDC discovery document. */
    class DiscoveryFailed(message: String) : IdenplaneException(message)

    /** Biometric authentication failed or was cancelled. */
    class BiometricAuthFailed(reason: String) :
        IdenplaneException("Biometric authentication failed: $reason")

    /** The login was cancelled by the user. */
    class LoginCancelled : IdenplaneException("Login was cancelled by the user")
}
