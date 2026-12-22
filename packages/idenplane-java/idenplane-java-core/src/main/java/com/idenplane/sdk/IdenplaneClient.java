package com.idenplane.sdk;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.idenplane.sdk.internal.ApacheHttpTransport;
import com.idenplane.sdk.internal.HttpTransport;
import com.idenplane.sdk.internal.JwksCache;
import com.idenplane.sdk.internal.JwsSignatures;
import com.idenplane.sdk.models.OpenIDConfiguration;
import com.idenplane.sdk.models.TokenClaims;
import com.idenplane.sdk.models.TokenResponse;
import com.idenplane.sdk.models.UserInfo;
import com.nimbusds.jwt.SignedJWT;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.ParseException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;

/**
 * Client for the OIDC/OAuth2 surface exposed by an Idenplane realm: discovery, JWKS-backed
 * token validation, the Authorization Code + PKCE flow, token refresh, user info, and logout.
 *
 * <p>An instance is safe to reuse and share across requests — the discovery document and JWKS
 * keys are cached internally and refreshed on expiry or on a JWKS cache miss (key rotation).
 *
 * <pre>{@code
 * IdenplaneClient client = IdenplaneClient.builder(
 *         "https://idenplane.example.com/realms/my-realm", "my-client-id")
 *     .build();
 *
 * AuthorizationRequest login = client.buildAuthorizationRequest(redirectUri, List.of());
 * // Store login in the user's session and redirect to login.getUrl().
 * // On callback, consume the saved login and check the state against login.getState().
 * TokenResponse tokens = client.exchangeAuthorizationCode(code, redirectUri, login.getCodeVerifier());
 * TokenClaims claims = client.validateIdToken(tokens.getIdToken(), login.getNonce());
 * }</pre>
 */
public final class IdenplaneClient {

    private static final Duration DEFAULT_DISCOVERY_TTL = Duration.ofHours(1);
    private static final Duration DEFAULT_JWKS_TTL = Duration.ofMinutes(15);
    // Tolerates small clock differences between the token issuer and this JVM, matching the
    // 60s default used by most mainstream OIDC client libraries.
    private static final Duration CLOCK_SKEW = Duration.ofSeconds(60);
    private static final Pattern AUTHORIZATION_TOKEN = Pattern.compile("[a-zA-Z0-9._~+/-]+=*");

    private final String issuer;
    private final String clientId;
    private final List<String> acceptedAudiences;
    private final String clientSecret;
    private final HttpTransport transport;
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final Clock clock;
    private final Duration discoveryTtl;
    private final List<String> uiLocales;
    private final DpopVerifier dpopVerifier;
    private final Map<String, CompletableFuture<TokenResponse>> refreshes = new ConcurrentHashMap<>();

    private OpenIDConfiguration discoveryCache;
    private Instant discoveryFetchedAt = Instant.EPOCH;
    private JwksCache jwksCache;

    private IdenplaneClient(Builder builder) {
        this.uiLocales = builder.uiLocales;
        this.dpopVerifier = builder.dpopVerifier;
        this.issuer = stripTrailingSlash(Objects.requireNonNull(builder.issuer, "issuer is required"));
        this.clientId = Objects.requireNonNull(builder.clientId, "clientId is required");
        this.acceptedAudiences = builder.acceptedAudiences.isEmpty() ? List.of(clientId) : builder.acceptedAudiences;
        this.clientSecret = builder.clientSecret;
        this.transport = builder.transport != null ? builder.transport : new ApacheHttpTransport();
        this.clock = builder.clock != null ? builder.clock : Clock.systemUTC();
        this.discoveryTtl = builder.discoveryTtl != null ? builder.discoveryTtl : DEFAULT_DISCOVERY_TTL;
    }

    /**
     * Starts building a client for a realm.
     *
     * @param issuer   the realm issuer URL, e.g. {@code https://host/realms/my-realm}
     *                 (matches the {@code iss} claim on tokens issued by that realm)
     * @param clientId the OAuth2 client ID registered in that realm
     * @return a new builder
     */
    public static Builder builder(String issuer, String clientId) {
        return new Builder(issuer, clientId);
    }

    /**
     * Fetches (and caches) the realm's OIDC discovery document.
     *
     * @return the discovery document
     */
    public synchronized OpenIDConfiguration discover() {
        if (discoveryCache == null || isStale(discoveryFetchedAt, discoveryTtl)) {
            String json = transport.get(issuer + "/.well-known/openid-configuration");
            try {
                discoveryCache = objectMapper.readValue(json, OpenIDConfiguration.class);
            } catch (Exception e) {
                throw new IdenplaneClientException("Failed to parse discovery document from " + issuer, e);
            }
            discoveryFetchedAt = clock.instant();
        }
        return discoveryCache;
    }

    /**
     * Validates an ID token's signature, expiry, issuer, audience and type, then checks the nonce
     * against the one saved for this sign-in.
     *
     * @param idToken       the raw ID token JWT
     * @param expectedNonce the original {@link AuthorizationRequest#getNonce()} from the user's session
     * @return the validated claims
     * @throws TokenValidationException if either nonce is missing, the nonces differ, or token validation fails
     */
    public TokenClaims validateIdToken(String idToken, String expectedNonce) {
        if (expectedNonce == null || expectedNonce.isBlank()) {
            throw new TokenValidationException("Expected nonce is required for ID token validation");
        }
        if (idToken == null || idToken.isBlank()) {
            throw new TokenValidationException("Missing ID token");
        }
        TokenClaims claims = validateIdTokenClaims(idToken);
        String nonce = claims.getNonce();
        if (nonce == null || nonce.isBlank()) {
            throw new TokenValidationException("ID token nonce is missing or invalid");
        }
        if (!MessageDigest.isEqual(expectedNonce.getBytes(StandardCharsets.UTF_8),
                nonce.getBytes(StandardCharsets.UTF_8))) {
            throw new TokenValidationException("ID token nonce mismatch");
        }
        return claims;
    }

    /**
     * Validates an ID token's signature, expiry, issuer, audience and type without checking a nonce.
     *
     * @param idToken the raw ID token JWT
     * @return the validated claims
     * @throws TokenValidationException if the signature or any claim check fails
     * @deprecated Only for flows that sent no nonce. For sign-in use {@link #validateIdToken(String, String)}.
     */
    @Deprecated
    public TokenClaims validateIdToken(String idToken) {
        return validateIdTokenClaims(idToken);
    }

    private TokenClaims validateIdTokenClaims(String idToken) {
        TokenClaims claims = validate(idToken, List.of(clientId));
        if (!"ID".equals(claims.getTyp())) {
            throw new TokenValidationException("Expected an ID token (typ=ID), got typ=" + claims.getTyp());
        }
        return claims;
    }

    /**
     * Validates an access token: verifies its RS256, ES256 or EdDSA signature against the realm's
     * JWKS, then checks expiry, issuer, audience, and that it really is an access token (not an ID
     * token).
     *
     * @param accessToken the raw access token JWT
     * @return the validated claims
     * @throws TokenValidationException if the signature or any claim check fails
     */
    public TokenClaims validateAccessToken(String accessToken) {
        TokenClaims claims = validateAccessTokenClaims(accessToken);
        if (DpopVerifier.thumbprint(claims.getConfirmation()) != null) {
            throw DpopVerifier.invalidToken("The access token requires the DPoP authorization scheme and a proof");
        }
        return claims;
    }

    /**
     * Authenticates an incoming HTTP request using its Authorization and DPoP headers.
     * Pass all DPoP header values and the externally visible request URI for DPoP requests.
     * DPoP presentations require {@link Builder#dpop(DpopVerifier)}.
     */
    public TokenClaims validateRequest(String authorization, String method, String requestUri, List<String> proofs) {
        if (authorization == null) {
            throw new TokenValidationException("Missing Authorization header");
        }
        int separator = authorization.indexOf(' ');
        String scheme = separator < 0 ? authorization : authorization.substring(0, separator);
        String token = separator < 0 ? "" : authorization.substring(separator + 1).trim();
        if ("DPoP".equalsIgnoreCase(scheme)) {
            if (dpopVerifier == null) {
                throw DpopVerifier.invalidToken("DPoP authorization is disabled");
            }
            if (!AUTHORIZATION_TOKEN.matcher(token).matches()) {
                throw DpopVerifier.invalidToken("Missing or malformed DPoP access token");
            }
            TokenClaims claims;
            try {
                claims = validateAccessTokenClaims(token);
            } catch (TokenValidationException e) {
                throw DpopVerifier.invalidToken("Invalid DPoP access token");
            }
            dpopVerifier.verify(token, claims.getConfirmation(), method, requestUri, proofs);
            return claims;
        }
        if ("Bearer".equalsIgnoreCase(scheme) && AUTHORIZATION_TOKEN.matcher(token).matches()) {
            return validateAccessToken(token);
        }
        throw new TokenValidationException("Missing Authorization: Bearer <token> header");
    }

    /** Whether this client accepts the DPoP authorization scheme on resource requests. */
    public boolean isDpopEnabled() {
        return dpopVerifier != null;
    }

    private TokenClaims validateAccessTokenClaims(String accessToken) {
        TokenClaims claims = validate(accessToken, acceptedAudiences);
        if (!"Bearer".equals(claims.getTyp())) {
            throw new TokenValidationException("Expected an access token (typ=Bearer), got typ=" + claims.getTyp());
        }
        return claims;
    }

    /**
     * Builds a sign-in request with fresh state, PKCE verifier and nonce. Save the returned
     * request in the user's session and verify the callback state before exchanging the code.
     *
     * @param redirectUri the registered redirect URI
     * @param scopes      additional scopes to request alongside {@code openid}
     * @return the URL and the values needed to complete this sign-in
     */
    public AuthorizationRequest buildAuthorizationRequest(String redirectUri, List<String> scopes) {
        return buildAuthorizationRequest(redirectUri, scopes, AuthorizationRequestOptions.none());
    }

    /**
     * Builds a sign-in request with optional parameters such as {@code ui_locales} or a
     * caller-supplied nonce. Pass the returned nonce to {@link #validateIdToken(String, String)}.
     *
     * @param redirectUri the registered redirect URI
     * @param scopes      additional scopes to request alongside {@code openid}
     * @param options     optional parameters, or {@code null} for the defaults
     * @return the URL and the values needed to complete this sign-in
     */
    public AuthorizationRequest buildAuthorizationRequest(String redirectUri, List<String> scopes,
                                                          AuthorizationRequestOptions options) {
        String state = PkceUtil.randomBase64Url();
        String verifier = PkceUtil.generateCodeVerifier();
        String nonce = requestNonce(options);
        String url = buildAuthorizationUrl(redirectUri, state, PkceUtil.deriveCodeChallenge(verifier),
                scopes, options, nonce);
        return new AuthorizationRequest(url, state, verifier, nonce);
    }

    private static String requestNonce(AuthorizationRequestOptions options) {
        String nonce = options == null ? null : options.getNonce();
        return nonce != null ? nonce : PkceUtil.randomBase64Url();
    }

    /**
     * Builds an authorization URL with caller-managed state and PKCE and a fresh nonce.
     *
     * @param redirectUri   the registered redirect URI
     * @param state         an opaque value echoed back on the callback — the caller must
     *                      generate it randomly and verify it matches, to mitigate CSRF
     * @param codeChallenge the S256 PKCE code challenge, see {@link PkceUtil#deriveCodeChallenge}
     * @param scopes        additional requested scopes; {@code openid} is always included
     * @return the fully-formed authorization URL
     * @deprecated Use {@link #buildAuthorizationRequest(String, List)} to retain the nonce for validation.
     */
    @Deprecated
    public String buildAuthorizationUrl(String redirectUri, String state, String codeChallenge, List<String> scopes) {
        return buildAuthorizationUrl(redirectUri, state, codeChallenge, scopes, AuthorizationRequestOptions.none());
    }

    /**
     * Builds the Authorization Code + PKCE authorization URL with optional request parameters:
     * {@code ui_locales} (the login page's language), {@code login_hint}, {@code prompt},
     * {@code acr_values}, {@code kc_idp_hint} and others. Without {@code uiLocales} in
     * {@code options}, the client's {@link Builder#uiLocales(String...)} is used.
     *
     * <p>Supply a fresh nonce with {@link AuthorizationRequestOptions.Builder#nonce(String)}
     * and save it for {@link #validateIdToken(String, String)}. Otherwise a nonce is generated
     * in the URL. Use {@link #buildAuthorizationRequest(String, List, AuthorizationRequestOptions)}
     * to get the generated nonce together with the URL.
     *
     * @param redirectUri   the registered redirect URI
     * @param state         an opaque value echoed back on the callback, see
     *                      {@link #buildAuthorizationUrl(String, String, String, List)}
     * @param codeChallenge the S256 PKCE code challenge
     * @param scopes        additional requested scopes; {@code openid} is always included
     * @param options       the optional parameters; {@code null} adds none
     * @return the fully-formed authorization URL
     */
    public String buildAuthorizationUrl(String redirectUri, String state, String codeChallenge, List<String> scopes,
                                        AuthorizationRequestOptions options) {
        return buildAuthorizationUrl(redirectUri, state, codeChallenge, scopes, options, requestNonce(options));
    }

    private String buildAuthorizationUrl(String redirectUri, String state, String codeChallenge, List<String> scopes,
                                         AuthorizationRequestOptions options, String nonce) {
        List<String> effectiveScopes = new ArrayList<>();
        effectiveScopes.add("openid");
        if (scopes != null) {
            for (String scope : scopes) {
                if (!effectiveScopes.contains(scope)) {
                    effectiveScopes.add(scope);
                }
            }
        }
        Map<String, String> params = new LinkedHashMap<>();
        params.put("response_type", "code");
        params.put("client_id", clientId);
        params.put("redirect_uri", redirectUri);
        params.put("scope", String.join(" ", effectiveScopes));
        params.put("state", state);
        params.put("nonce", nonce);
        params.put("code_challenge", codeChallenge);
        params.put("code_challenge_method", "S256");
        AuthorizationRequestOptions effective = options != null ? options : AuthorizationRequestOptions.none();
        for (Map.Entry<String, String> entry : effective.toParams(uiLocales).entrySet()) {
            // The builder refuses protected names already; never let one replace a fixed parameter.
            if (!AuthorizationRequestOptions.PROTECTED_PARAMS.contains(entry.getKey())) {
                params.put(entry.getKey(), entry.getValue());
            }
        }
        return buildUrl(discover().getAuthorizationEndpoint(), params);
    }

    /**
     * Exchanges an authorization code for tokens (Authorization Code + PKCE flow).
     *
     * @param code         the authorization code returned to the redirect URI
     * @param redirectUri  the same redirect URI used to build the authorization request
     * @param codeVerifier the PKCE code verifier that produced the original code challenge
     * @return the token response
     */
    public TokenResponse exchangeAuthorizationCode(String code, String redirectUri, String codeVerifier) {
        Map<String, String> form = new LinkedHashMap<>();
        form.put("grant_type", "authorization_code");
        form.put("client_id", clientId);
        form.put("code", code);
        form.put("redirect_uri", redirectUri);
        form.put("code_verifier", codeVerifier);
        addClientSecretIfPresent(form);
        return postForToken(form);
    }

    /**
     * Exchanges a refresh token for a new token response.
     * Concurrent exchanges of the same token on this client share the response.
     *
     * @param refreshToken a refresh token previously issued to this client
     * @return the new token response
     */
    public TokenResponse refreshToken(String refreshToken) {
        Objects.requireNonNull(refreshToken, "refreshToken is required");
        CompletableFuture<TokenResponse> pending = new CompletableFuture<>();
        CompletableFuture<TokenResponse> existing = refreshes.putIfAbsent(refreshToken, pending);
        if (existing != null) {
            try {
                return existing.join();
            } catch (CompletionException e) {
                if (e.getCause() instanceof RuntimeException cause) throw cause;
                if (e.getCause() instanceof Error cause) throw cause;
                throw e;
            }
        }
        try {
            TokenResponse tokens = exchangeRefreshToken(refreshToken);
            pending.complete(tokens);
            return tokens;
        } catch (RuntimeException | Error e) {
            pending.completeExceptionally(e);
            throw e;
        } finally {
            refreshes.remove(refreshToken, pending);
        }
    }

    private TokenResponse exchangeRefreshToken(String refreshToken) {
        Map<String, String> form = new LinkedHashMap<>();
        form.put("grant_type", "refresh_token");
        form.put("client_id", clientId);
        form.put("refresh_token", refreshToken);
        addClientSecretIfPresent(form);
        return postForToken(form);
    }

    /**
     * Retrieves the authenticated user's profile from the realm's userinfo endpoint.
     *
     * @param accessToken a valid access token
     * @return the user's profile information
     */
    public UserInfo getUserInfo(String accessToken) {
        String json = transport.getWithBearerToken(discover().getUserinfoEndpoint(), accessToken);
        try {
            return objectMapper.readValue(json, UserInfo.class);
        } catch (Exception e) {
            throw new IdenplaneClientException("Failed to parse userinfo response", e);
        }
    }

    /**
     * Builds a logout (end-session) URL. Only meaningful if the realm's discovery document
     * advertises an {@code end_session_endpoint}.
     *
     * @param idTokenHint            the ID token issued at login, hinting who is logging out;
     *                               may be {@code null}
     * @param postLogoutRedirectUri  where to redirect the user after logout; may be {@code null}
     * @return the end-session URL
     * @throws IdenplaneClientException if the realm has no {@code end_session_endpoint}
     */
    public String buildLogoutUrl(String idTokenHint, String postLogoutRedirectUri) {
        String endSessionEndpoint = discover().getEndSessionEndpoint();
        if (endSessionEndpoint == null) {
            throw new IdenplaneClientException("This realm does not advertise an end_session_endpoint");
        }
        Map<String, String> params = new LinkedHashMap<>();
        if (idTokenHint != null) {
            params.put("id_token_hint", idTokenHint);
        }
        if (postLogoutRedirectUri != null) {
            params.put("post_logout_redirect_uri", postLogoutRedirectUri);
        }
        return buildUrl(endSessionEndpoint, params);
    }

    private TokenClaims validate(String jwt, List<String> audiences) {
        SignedJWT signedJwt;
        try {
            signedJwt = SignedJWT.parse(jwt);
        } catch (ParseException e) {
            throw new TokenValidationException("Malformed JWT", e);
        }

        // An explicit allow-list rather than whatever the token names: a realm signs with RS256,
        // or ES256 / EdDSA where the realm or the client chooses them (see jwk.service.ts), so
        // RS384/RS512/PS256, HMAC and "none" are refused up front, the way OIDC Core 3.1.3.7
        // (verify alg matches what was negotiated) asks. The key the kid names must also fit the
        // algorithm (JwsSignatures).
        if (!JwsSignatures.SUPPORTED_ALGORITHMS.contains(signedJwt.getHeader().getAlgorithm())) {
            throw new TokenValidationException(
                    "Unexpected JWS algorithm: " + signedJwt.getHeader().getAlgorithm());
        }

        String keyId = signedJwt.getHeader().getKeyID();
        if (keyId == null) {
            throw new TokenValidationException("JWT header is missing 'kid'");
        }
        JwsSignatures.verify(signedJwt, jwks().getKey(keyId));

        TokenClaims claims;
        try {
            claims = objectMapper.readValue(signedJwt.getPayload().toString(), TokenClaims.class);
        } catch (Exception e) {
            throw new TokenValidationException("Failed to parse token claims", e);
        }

        Instant now = clock.instant();
        if (claims.getExp() == 0 || Instant.ofEpochSecond(claims.getExp()).plus(CLOCK_SKEW).isBefore(now)) {
            throw new TokenValidationException("Token has expired");
        }
        if (claims.getIat() != 0 && Instant.ofEpochSecond(claims.getIat()).minus(CLOCK_SKEW).isAfter(now)) {
            throw new TokenValidationException("Token issued-at claim is in the future");
        }
        if (!issuer.equals(claims.getIss())) {
            throw new TokenValidationException("Unexpected issuer: " + claims.getIss());
        }
        Object audience = claims.getAud();
        boolean audienceMatches = audience instanceof List<?> values
                ? values.stream().anyMatch(value -> value instanceof String && audiences.contains(value))
                : audience instanceof String && audiences.contains(audience);
        if (!audienceMatches) {
            throw new TokenValidationException("Unexpected audience: " + audience);
        }

        return claims;
    }

    private JwksCache jwks() {
        if (jwksCache == null) {
            jwksCache = new JwksCache(discover().getJwksUri(), transport, DEFAULT_JWKS_TTL, clock);
        }
        return jwksCache;
    }

    private boolean isStale(Instant fetchedAt, Duration ttl) {
        return Duration.between(fetchedAt, clock.instant()).compareTo(ttl) >= 0;
    }

    private void addClientSecretIfPresent(Map<String, String> form) {
        if (clientSecret != null) {
            form.put("client_secret", clientSecret);
        }
    }

    private TokenResponse postForToken(Map<String, String> form) {
        String json = transport.postForm(discover().getTokenEndpoint(), form);
        try {
            return objectMapper.readValue(json, TokenResponse.class);
        } catch (Exception e) {
            throw new IdenplaneClientException("Failed to parse token response", e);
        }
    }

    private static String buildUrl(String base, Map<String, String> params) {
        StringBuilder query = new StringBuilder();
        for (Map.Entry<String, String> entry : params.entrySet()) {
            if (entry.getValue() == null) {
                continue;
            }
            if (query.length() > 0) {
                query.append('&');
            }
            query.append(urlEncode(entry.getKey())).append('=').append(urlEncode(entry.getValue()));
        }
        if (query.length() == 0) {
            return base;
        }
        return base + (base.contains("?") ? '&' : '?') + query;
    }

    private static String urlEncode(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8);
    }

    private static String stripTrailingSlash(String url) {
        return url.endsWith("/") ? url.substring(0, url.length() - 1) : url;
    }

    /**
     * Builder for {@link IdenplaneClient}.
     */
    public static final class Builder {
        private final String issuer;
        private final String clientId;
        private String clientSecret;
        private List<String> acceptedAudiences = List.of();
        private HttpTransport transport;
        private Clock clock;
        private Duration discoveryTtl;
        private List<String> uiLocales;
        private DpopVerifier dpopVerifier;

        private Builder(String issuer, String clientId) {
            this.issuer = issuer;
            this.clientId = clientId;
        }

        /**
         * Sets the client secret, for confidential clients. Public/native clients (mobile, SPA)
         * should omit this and rely on PKCE alone.
         */
        public Builder clientSecret(String clientSecret) {
            this.clientSecret = clientSecret;
            return this;
        }

        /** Sets the allowed access-token audiences. Defaults to the OAuth2 client ID. */
        public Builder acceptedAudiences(List<String> audiences) {
            this.acceptedAudiences = List.copyOf(audiences);
            return this;
        }

        /**
         * Overrides the HTTP transport. Intended for tests; production code should leave this
         * unset to use the default Apache HttpClient 5-backed transport.
         */
        public Builder transport(HttpTransport transport) {
            this.transport = transport;
            return this;
        }

        /**
         * Overrides the clock used for token expiry and cache TTL checks. Intended for tests.
         */
        public Builder clock(Clock clock) {
            this.clock = clock;
            return this;
        }

        /**
         * Overrides how long the discovery document is cached before being refetched.
         */
        public Builder discoveryTtl(Duration discoveryTtl) {
            this.discoveryTtl = discoveryTtl;
            return this;
        }

        /**
         * Language(s) of the hosted login page, sent as {@code ui_locales} on every
         * authorization URL whose options set none.
         * Default: none, so the server picks the language.
         */
        public Builder uiLocales(String... uiLocales) {
            this.uiLocales = uiLocales == null ? null : List.of(uiLocales);
            return this;
        }

        /** Enables DPoP resource requests. Reuse the verifier across requests for replay protection. */
        public Builder dpop(DpopVerifier verifier) {
            this.dpopVerifier = Objects.requireNonNull(verifier, "verifier is required");
            return this;
        }

        public IdenplaneClient build() {
            return new IdenplaneClient(this);
        }
    }
}
