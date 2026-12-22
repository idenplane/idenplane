package com.idenplane.sdk;

import com.idenplane.sdk.models.TokenClaims;
import com.idenplane.sdk.models.TokenResponse;
import com.idenplane.sdk.models.UserInfo;
import com.idenplane.sdk.internal.HttpTransport;
import com.nimbusds.jwt.JWTClaimsSet;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class IdenplaneClientTest {

    private static final String ISSUER = "https://idenplane.test/realms/test-realm";
    private static final String CLIENT_ID = "my-client";
    private static final String AUTHORIZATION_ENDPOINT = ISSUER + "/protocol/openid-connect/auth";
    private static final String TOKEN_ENDPOINT = ISSUER + "/protocol/openid-connect/token";
    private static final String USERINFO_ENDPOINT = ISSUER + "/protocol/openid-connect/userinfo";
    private static final String JWKS_URI = ISSUER + "/protocol/openid-connect/certs";
    private static final String END_SESSION_ENDPOINT = ISSUER + "/protocol/openid-connect/logout";
    private static final String DISCOVERY_URL = ISSUER + "/.well-known/openid-configuration";

    private static final Instant NOW = Instant.parse("2026-08-03T12:00:00Z");

    private TestTokens signingKey;
    private FakeHttpTransport transport;
    private IdenplaneClient client;

    @BeforeEach
    void setUp() {
        signingKey = TestTokens.generate();
        transport = new FakeHttpTransport()
                .withGetResponse(DISCOVERY_URL, discoveryJson())
                .withGetResponse(JWKS_URI, signingKey.jwksJson());
        client = IdenplaneClient.builder(ISSUER, CLIENT_ID)
                .transport(transport)
                .clock(Clock.fixed(NOW, ZoneOffset.UTC))
                .build();
    }

    private static String discoveryJson() {
        return "{"
                + "\"issuer\":\"" + ISSUER + "\","
                + "\"authorization_endpoint\":\"" + AUTHORIZATION_ENDPOINT + "\","
                + "\"token_endpoint\":\"" + TOKEN_ENDPOINT + "\","
                + "\"userinfo_endpoint\":\"" + USERINFO_ENDPOINT + "\","
                + "\"jwks_uri\":\"" + JWKS_URI + "\","
                + "\"end_session_endpoint\":\"" + END_SESSION_ENDPOINT + "\""
                + "}";
    }

    private JWTClaimsSet.Builder baseClaims(String typ, long expEpochSeconds) {
        return new JWTClaimsSet.Builder()
                .claim("iss", ISSUER)
                .claim("sub", "user-123")
                .claim("aud", CLIENT_ID)
                .claim("azp", CLIENT_ID)
                .claim("sid", "session-abc")
                .claim("typ", typ)
                .claim("iat", NOW.getEpochSecond())
                .claim("exp", expEpochSeconds);
    }

    private String validAccessToken() {
        JWTClaimsSet claims = baseClaims("Bearer", NOW.plusSeconds(300).getEpochSecond())
                .claim("scope", "openid profile email")
                .claim("realm_access", Map.of("roles", List.of("user", "admin")))
                .claim("resource_access", Map.of(CLIENT_ID, Map.of("roles", List.of("viewer"))))
                .build();
        return signingKey.sign(claims);
    }

    private String validIdToken() {
        JWTClaimsSet claims = baseClaims("ID", NOW.plusSeconds(300).getEpochSecond())
                .claim("auth_time", NOW.getEpochSecond())
                .claim("name", "Ada Lovelace")
                .claim("email", "ada@example.com")
                .build();
        return signingKey.sign(claims);
    }

    @Test
    void discover_parsesDiscoveryDocument() {
        var config = client.discover();

        assertThat(config.getIssuer()).isEqualTo(ISSUER);
        assertThat(config.getAuthorizationEndpoint()).isEqualTo(AUTHORIZATION_ENDPOINT);
        assertThat(config.getTokenEndpoint()).isEqualTo(TOKEN_ENDPOINT);
        assertThat(config.getJwksUri()).isEqualTo(JWKS_URI);
    }

    @Test
    void discover_isCachedAcrossCalls() {
        client.discover();
        client.discover();

        assertThat(transport.requestedGetUrls).filteredOn(DISCOVERY_URL::equals).hasSize(1);
    }

    @Test
    void validateAccessToken_succeedsForValidTokenAndExposesRoles() {
        TokenClaims claims = client.validateAccessToken(validAccessToken());

        assertThat(claims.getSub()).isEqualTo("user-123");
        assertThat(claims.getAudAsString()).isEqualTo(CLIENT_ID);
        assertThat(claims.getTyp()).isEqualTo("Bearer");
        assertThat(claims.getRealmRoles()).containsExactlyInAnyOrder("user", "admin");
        assertThat(claims.getResourceRoles(CLIENT_ID)).containsExactly("viewer");
    }

    @Test
    void validateIdToken_succeedsForValidToken() {
        TokenClaims claims = client.validateIdToken(validIdToken());

        assertThat(claims.getSub()).isEqualTo("user-123");
        assertThat(claims.getTyp()).isEqualTo("ID");
        assertThat(claims.getName()).isEqualTo("Ada Lovelace");
        assertThat(claims.getEmail()).isEqualTo("ada@example.com");
    }

    @Test
    void validateIdToken_bindsTheTokenToTheCorrectSignIn() {
        AuthorizationRequest first = client.buildAuthorizationRequest("https://app.example.com/cb", List.of());
        AuthorizationRequest second = client.buildAuthorizationRequest("https://app.example.com/cb", List.of());
        String token = signingKey.sign(baseClaims("ID", NOW.plusSeconds(300).getEpochSecond())
                .claim("nonce", first.getNonce()).build());

        assertThat(client.validateIdToken(token, first.getNonce()).getSub()).isEqualTo("user-123");
        assertThatThrownBy(() -> client.validateIdToken(token, second.getNonce()))
                .isInstanceOf(TokenValidationException.class)
                .hasMessage("ID token nonce mismatch");
    }

    @Test
    void validateIdToken_rejectsMissingOrBlankNonceInTheToken() {
        String missing = validIdToken();
        String blank = signingKey.sign(baseClaims("ID", NOW.plusSeconds(300).getEpochSecond())
                .claim("nonce", " ").build());

        for (String token : List.of(missing, blank)) {
            assertThatThrownBy(() -> client.validateIdToken(token, "expected"))
                    .isInstanceOf(TokenValidationException.class)
                    .hasMessageContaining("missing").hasMessageContaining("nonce");
        }
    }

    @Test
    void validateIdToken_requiresAStringNonce() {
        for (Object value : List.of(123, true)) {
            String token = signingKey.sign(baseClaims("ID", NOW.plusSeconds(300).getEpochSecond())
                    .claim("nonce", value).build());

            assertThatThrownBy(() -> client.validateIdToken(token, value.toString()))
                    .isInstanceOf(TokenValidationException.class).hasMessageContaining("nonce");
        }
    }

    @Test
    void validateIdToken_requiresAnIdTokenForSignIn() {
        for (String token : Arrays.asList(null, "", " ")) {
            assertThatThrownBy(() -> client.validateIdToken(token, "expected"))
                    .isInstanceOf(TokenValidationException.class).hasMessageContaining("Missing ID token");
        }
    }

    @Test
    void validateIdToken_neverSkipsTheCheckIfTheSavedNonceWasLost() {
        String token = validIdToken();
        for (String expected : Arrays.asList(null, "", " ")) {
            assertThatThrownBy(() -> client.validateIdToken(token, expected))
                    .isInstanceOf(TokenValidationException.class)
                    .hasMessageContaining("Expected nonce");
        }
    }

    @Test
    void validateIdToken_stillChecksTypeAndSignatureWithAMatchingNonce() {
        JWTClaimsSet claims = baseClaims("ID", NOW.plusSeconds(300).getEpochSecond())
                .claim("nonce", "expected").build();
        String forged = signingKey.signWithMismatchedKey(claims, TestTokens.generate());
        String accessToken = signingKey.sign(new JWTClaimsSet.Builder(claims).claim("typ", "Bearer").build());

        assertThatThrownBy(() -> client.validateIdToken(forged, "expected"))
                .isInstanceOf(TokenValidationException.class).hasMessageContaining("signature");
        assertThatThrownBy(() -> client.validateIdToken(accessToken, "expected"))
                .isInstanceOf(TokenValidationException.class).hasMessageContaining("typ=ID");
    }

    @Test
    void validateAccessToken_rejectsAnIdTokenPresentedAsAccessToken() {
        String idToken = validIdToken();

        assertThatThrownBy(() -> client.validateAccessToken(idToken))
                .isInstanceOf(TokenValidationException.class)
                .hasMessageContaining("typ=Bearer");
    }

    @Test
    void validateIdToken_rejectsAnAccessTokenPresentedAsIdToken() {
        String accessToken = validAccessToken();

        assertThatThrownBy(() -> client.validateIdToken(accessToken))
                .isInstanceOf(TokenValidationException.class)
                .hasMessageContaining("typ=ID");
    }

    @Test
    void validate_rejectsExpiredToken() {
        String expired = signingKey.sign(baseClaims("Bearer", NOW.minusSeconds(600).getEpochSecond()).build());

        assertThatThrownBy(() -> client.validateAccessToken(expired))
                .isInstanceOf(TokenValidationException.class)
                .hasMessageContaining("expired");
    }

    @Test
    void validate_toleratesClockSkewWithinBounds() {
        // Expired 30s ago — inside the 60s clock-skew tolerance, so this must still pass.
        String barelyExpired = signingKey.sign(
                baseClaims("Bearer", NOW.minusSeconds(30).getEpochSecond()).build());

        assertThat(client.validateAccessToken(barelyExpired)).isNotNull();
    }

    @Test
    void validate_rejectsWrongIssuer() {
        JWTClaimsSet claims = baseClaims("Bearer", NOW.plusSeconds(300).getEpochSecond())
                .claim("iss", "https://not-the-real-issuer.example.com/realms/other")
                .build();
        String token = signingKey.sign(claims);

        assertThatThrownBy(() -> client.validateAccessToken(token))
                .isInstanceOf(TokenValidationException.class)
                .hasMessageContaining("issuer");
    }

    @Test
    void validate_rejectsWrongAudience() {
        JWTClaimsSet claims = baseClaims("Bearer", NOW.plusSeconds(300).getEpochSecond())
                .claim("aud", "some-other-client")
                .build();
        String token = signingKey.sign(claims);

        assertThatThrownBy(() -> client.validateAccessToken(token))
                .isInstanceOf(TokenValidationException.class)
                .hasMessageContaining("audience");
    }

    @Test
    void validateAccessToken_acceptsConfiguredResourceAudienceInEitherShape() {
        String audience = "https://api.example.com/orders";
        IdenplaneClient resourceClient = IdenplaneClient.builder(ISSUER, CLIENT_ID)
                .transport(transport)
                .clock(Clock.fixed(NOW, ZoneOffset.UTC))
                .acceptedAudiences(List.of(audience))
                .build();

        for (Object claim : List.of(audience, List.of("https://api.example.com/profile", audience))) {
            String token = signingKey.sign(baseClaims("Bearer", NOW.plusSeconds(300).getEpochSecond())
                    .claim("aud", claim).build());
            assertThat(resourceClient.validateAccessToken(token).getSub()).isEqualTo("user-123");
        }
        assertThatThrownBy(() -> resourceClient.validateAccessToken(validAccessToken()))
                .isInstanceOf(TokenValidationException.class).hasMessageContaining("audience");
        assertThat(resourceClient.validateIdToken(validIdToken()).getSub()).isEqualTo("user-123");
    }

    @Test
    void validateAccessToken_findsTheDefaultAudienceBeyondTheFirstEntry() {
        String token = signingKey.sign(baseClaims("Bearer", NOW.plusSeconds(300).getEpochSecond())
                .claim("aud", List.of("other-api", CLIENT_ID)).build());
        assertThat(client.validateAccessToken(token).getSub()).isEqualTo("user-123");
    }

    @Test
    void validate_rejectsTokenSignedWithAnUnrelatedKey() {
        TestTokens attackerKey = TestTokens.generate();
        JWTClaimsSet claims = baseClaims("Bearer", NOW.plusSeconds(300).getEpochSecond()).build();
        // Header kid matches the real signing key's kid (as registered in the realm's JWKS),
        // but the signature itself is produced by a different, attacker-controlled key.
        String forged = signingKey.signWithMismatchedKey(claims, attackerKey);

        assertThatThrownBy(() -> client.validateAccessToken(forged))
                .isInstanceOf(TokenValidationException.class)
                .hasMessageContaining("signature");
    }

    @Test
    void validate_rejectsMalformedJwt() {
        assertThatThrownBy(() -> client.validateAccessToken("not-a-jwt"))
                .isInstanceOf(TokenValidationException.class);
    }

    @Test
    void jwksCacheMiss_refreshesOnceAndRecoversFromKeyRotation() {
        TestTokens rotatedKey = TestTokens.generate();
        // The client's cache is warmed with only the old key; the token below is signed with a
        // key that only shows up in the JWKS *after* rotation.
        transport.withGetResponses(JWKS_URI, signingKey.jwksJson(), rotatedKey.jwksJson());
        JWTClaimsSet claims = baseClaims("Bearer", NOW.plusSeconds(300).getEpochSecond()).build();
        String tokenFromRotatedKey = rotatedKey.sign(claims);

        TokenClaims validated = client.validateAccessToken(tokenFromRotatedKey);

        assertThat(validated.getSub()).isEqualTo("user-123");
        assertThat(transport.requestedGetUrls).filteredOn(JWKS_URI::equals).hasSize(2);
    }

    @Test
    void jwksCacheMiss_failsAfterOneRefreshIfKeyStillUnknown() {
        JWTClaimsSet claims = baseClaims("Bearer", NOW.plusSeconds(300).getEpochSecond()).build();
        String tokenFromUnknownKey = TestTokens.generate().sign(claims);

        // TokenValidationException, not IdenplaneClientException: an unresolvable kid is bad
        // caller input (a 401-shaped problem), not an infrastructure failure — a caller that
        // maps TokenValidationException to 401 and everything else to 500 must get this right.
        assertThatThrownBy(() -> client.validateAccessToken(tokenFromUnknownKey))
                .isInstanceOf(TokenValidationException.class)
                .hasMessageContaining("No signing key found");
    }

    @Test
    void jwksCacheMiss_isRateLimitedAcrossRepeatedMisses() {
        JWTClaimsSet claims = baseClaims("Bearer", NOW.plusSeconds(300).getEpochSecond()).build();
        String tokenFromUnknownKey = TestTokens.generate().sign(claims);

        assertThatThrownBy(() -> client.validateAccessToken(tokenFromUnknownKey))
                .isInstanceOf(TokenValidationException.class);
        long jwksCallsAfterFirstMiss = transport.requestedGetUrls.stream().filter(JWKS_URI::equals).count();

        assertThatThrownBy(() -> client.validateAccessToken(tokenFromUnknownKey))
                .isInstanceOf(TokenValidationException.class);
        long jwksCallsAfterSecondMiss = transport.requestedGetUrls.stream().filter(JWKS_URI::equals).count();

        // The clock never advances in this test, so the second miss must NOT trigger another
        // JWKS fetch — otherwise an attacker could force unlimited outbound requests to the
        // realm's own JWKS endpoint just by sending many distinct unknown kids.
        assertThat(jwksCallsAfterSecondMiss).isEqualTo(jwksCallsAfterFirstMiss);
    }

    @Test
    void validate_rejectsTokenWithUnexpectedAlgorithm() {
        JWTClaimsSet claims = baseClaims("Bearer", NOW.plusSeconds(300).getEpochSecond()).build();
        // Still a cryptographically valid RSA signature from the real key — RSASSAVerifier alone
        // would accept RS384, so this specifically exercises the explicit alg pin, not signature
        // verification.
        String token = signingKey.signWithAlgorithm(claims, com.nimbusds.jose.JWSAlgorithm.RS384);

        assertThatThrownBy(() -> client.validateAccessToken(token))
                .isInstanceOf(TokenValidationException.class)
                .hasMessageContaining("algorithm");
    }

    @Test
    void buildAuthorizationRequest_returnsFreshIndependentValuesForEachSignIn() {
        AuthorizationRequestOptions options = AuthorizationRequestOptions.builder().uiLocales("ar").build();
        AuthorizationRequest first = client.buildAuthorizationRequest("https://app.example.com/cb", List.of(), options);
        AuthorizationRequest second = client.buildAuthorizationRequest("https://app.example.com/cb", List.of(), options);

        assertThat(first.getNonce()).matches("[A-Za-z0-9_-]{43}")
                .isNotEqualTo(first.getState()).isNotEqualTo(first.getCodeVerifier());
        assertThat(first.getUrl()).containsOnlyOnce("nonce=").doesNotContain(first.getCodeVerifier());
        assertThat(first.getUrl().split("[?&]")).contains("state=" + first.getState(), "nonce=" + first.getNonce(),
                "code_challenge=" + PkceUtil.deriveCodeChallenge(first.getCodeVerifier()),
                "code_challenge_method=S256", "ui_locales=ar");
        assertThat(second.getNonce()).isNotEqualTo(first.getNonce());
        assertThat(second.getState()).isNotEqualTo(first.getState());
        assertThat(second.getCodeVerifier()).isNotEqualTo(first.getCodeVerifier());
    }

    @Test
    void buildAuthorizationRequest_returnsTheSuppliedNonceAndEncodesItOnce() {
        String nonce = "one+two&three/=é";
        AuthorizationRequestOptions options = AuthorizationRequestOptions.builder().nonce(nonce).build();
        AuthorizationRequest login = client.buildAuthorizationRequest("https://app.example.com/cb", List.of(), options);

        assertThat(login.getNonce()).isEqualTo(nonce);
        String encoded = "nonce=one%2Btwo%26three%2F%3D%C3%A9";
        assertThat(login.getUrl()).containsOnlyOnce("nonce=").contains(encoded);
        assertThat(client.buildAuthorizationUrl("https://app.example.com/cb", "s", "c", List.of(), options))
                .containsOnlyOnce("nonce=").contains(encoded);
    }

    @Test
    void authorizationRequestOptions_refuseBlankNonces() {
        for (String nonce : List.of("", " ")) {
            assertThatThrownBy(() -> AuthorizationRequestOptions.builder().nonce(nonce))
                    .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("nonce");
        }
    }

    @Test
    void buildAuthorizationUrl_includesRequiredPkceAndOidcParams() {
        String url = client.buildAuthorizationUrl(
                "https://app.example.com/callback", "xyz-state", "abc-challenge", List.of("email"));

        assertThat(url).startsWith(AUTHORIZATION_ENDPOINT + "?");
        assertThat(url).contains("response_type=code");
        assertThat(url).contains("client_id=" + CLIENT_ID);
        assertThat(url).contains("redirect_uri=https%3A%2F%2Fapp.example.com%2Fcallback");
        assertThat(url).contains("scope=openid+email");
        assertThat(url).contains("state=xyz-state");
        assertThat(url).containsOnlyOnce("nonce=").containsPattern("[?&]nonce=[A-Za-z0-9_-]{43}(&|$)");
        assertThat(url).contains("code_challenge=abc-challenge");
        assertThat(url).contains("code_challenge_method=S256");
    }

    @Test
    void buildAuthorizationUrl_doesNotDuplicateOpenidScope() {
        String url = client.buildAuthorizationUrl("https://app.example.com/callback", "s", "c",
                List.of("openid", "email"));

        String scopeParam = Arrays.stream(url.split("[?&]"))
                .filter(param -> param.startsWith("scope="))
                .findFirst()
                .orElseThrow();
        assertThat(scopeParam).isEqualTo("scope=openid+email");
    }

    @Test
    void buildAuthorizationUrl_addsTheOptionalParameters() {
        AuthorizationRequestOptions options = AuthorizationRequestOptions.builder()
                .uiLocales("ar", "en")
                .loginHint("alice+1@example.com")
                .prompt("login")
                .acrValues("mfa", "phr")
                .idpHint("google")
                .extraParam("max_age", "300")
                .extraParam("ui_locales", "de")
                .build();

        String url = client.buildAuthorizationUrl("https://app.example.com/callback", "s", "c", List.of(), options);

        assertThat(url).contains("ui_locales=ar+en");
        assertThat(url).doesNotContain("ui_locales=de");
        assertThat(url).contains("login_hint=alice%2B1%40example.com");
        assertThat(url).contains("prompt=login");
        assertThat(url).contains("acr_values=mfa+phr");
        assertThat(url).contains("kc_idp_hint=google");
        assertThat(url).contains("max_age=300");
        assertThat(url).contains("code_challenge_method=S256");
    }

    @Test
    void buildAuthorizationUrl_withNullOptionsStillSendsANonce() {
        String url = client.buildAuthorizationUrl("https://app.example.com/callback", "s", "c", List.of(), null);

        assertThat(url).containsOnlyOnce("nonce=");
        assertThat(url).doesNotContain("ui_locales").doesNotContain("prompt").doesNotContain("kc_idp_hint");
    }

    @Test
    void buildAuthorizationUrl_usesTheClientUiLocalesUnlessTheOptionsSetThem() {
        IdenplaneClient withLocale = IdenplaneClient.builder(ISSUER, CLIENT_ID)
                .transport(transport)
                .uiLocales("fr")
                .build();

        assertThat(withLocale.buildAuthorizationUrl("https://app.example.com/cb", "s", "c", List.of()))
                .contains("ui_locales=fr");
        assertThat(withLocale.buildAuthorizationUrl("https://app.example.com/cb", "s", "c", List.of(),
                AuthorizationRequestOptions.builder().uiLocales("ar").build()))
                .contains("ui_locales=ar").doesNotContain("ui_locales=fr");
    }

    @Test
    void authorizationRequestOptions_refuseEveryProtectedParameter() {
        assertThat(AuthorizationRequestOptions.PROTECTED_PARAMS).contains("nonce");
        for (String name : AuthorizationRequestOptions.PROTECTED_PARAMS) {
            assertThatThrownBy(() -> AuthorizationRequestOptions.builder().extraParam(name, "attacker"))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("extraParams cannot set \"" + name + "\"");
        }
    }

    @Test
    void exchangeAuthorizationCode_postsExpectedFormAndParsesResponse() {
        transport.withPostResponse(TOKEN_ENDPOINT, "{"
                + "\"access_token\":\"at-123\","
                + "\"token_type\":\"Bearer\","
                + "\"expires_in\":300,"
                + "\"refresh_token\":\"rt-456\","
                + "\"id_token\":\"idtok-789\","
                + "\"session_state\":\"session-123\","
                + "\"scope\":\"openid profile\""
                + "}");

        TokenResponse response = client.exchangeAuthorizationCode("auth-code", "https://app.example.com/cb", "verifier-1");

        assertThat(response.getAccessToken()).isEqualTo("at-123");
        assertThat(response.getRefreshToken()).isEqualTo("rt-456");
        assertThat(response.getIdToken()).isEqualTo("idtok-789");
        assertThat(response.getScope()).isEqualTo("openid profile");
        Map<String, String> form = transport.postedForms.get(0);
        assertThat(form).containsEntry("grant_type", "authorization_code");
        assertThat(form).containsEntry("code", "auth-code");
        assertThat(form).containsEntry("code_verifier", "verifier-1");
        assertThat(form).doesNotContainKey("client_secret");
    }

    @Test
    void exchangeAuthorizationCode_includesClientSecretForConfidentialClients() {
        IdenplaneClient confidentialClient = IdenplaneClient.builder(ISSUER, CLIENT_ID)
                .clientSecret("shh-secret")
                .transport(transport)
                .clock(Clock.fixed(NOW, ZoneOffset.UTC))
                .build();
        transport.withPostResponse(TOKEN_ENDPOINT, "{\"access_token\":\"at\",\"token_type\":\"Bearer\",\"expires_in\":300}");

        confidentialClient.exchangeAuthorizationCode("code", "https://app.example.com/cb", "verifier");

        assertThat(transport.postedForms.get(0)).containsEntry("client_secret", "shh-secret");
    }

    @Test
    void refreshToken_postsRefreshTokenGrant() {
        transport.withPostResponse(TOKEN_ENDPOINT, "{"
                + "\"access_token\":\"new-at\","
                + "\"token_type\":\"Bearer\","
                + "\"expires_in\":300,"
                + "\"session_state\":\"session-123\","
                + "\"scope\":\"openid profile\""
                + "}");

        TokenResponse response = client.refreshToken("old-refresh-token");

        assertThat(response.getAccessToken()).isEqualTo("new-at");
        assertThat(response.getScope()).isEqualTo("openid profile");
        assertThat(transport.postedForms.get(0)).containsEntry("grant_type", "refresh_token");
        assertThat(transport.postedForms.get(0)).containsEntry("refresh_token", "old-refresh-token");
    }

    @Test
    void refreshToken_concurrentCallsShareOneGrant() throws Exception {
        CountDownLatch posted = new CountDownLatch(1);
        CountDownLatch respond = new CountDownLatch(1);
        AtomicInteger posts = new AtomicInteger();
        HttpTransport blockingTransport = new HttpTransport() {
            @Override public String get(String url) { return discoveryJson(); }
            @Override public String getWithBearerToken(String url, String token) { throw new AssertionError(url); }
            @Override public String postForm(String url, Map<String, String> form) {
                posts.incrementAndGet();
                posted.countDown();
                try {
                    respond.await();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new AssertionError(e);
                }
                return "{\"access_token\":\"new-at\",\"refresh_token\":\"new-rt\",\"token_type\":\"Bearer\"}";
            }
        };
        IdenplaneClient refreshingClient = IdenplaneClient.builder(ISSUER, CLIENT_ID)
                .transport(blockingTransport).build();
        var first = new FutureTask<>(() -> refreshingClient.refreshToken("old-refresh-token"));
        var second = new FutureTask<>(() -> refreshingClient.refreshToken("old-refresh-token"));
        Thread secondCaller = new Thread(second);
        new Thread(first).start();
        try {
            assertThat(posted.await(5, TimeUnit.SECONDS)).isTrue();
            secondCaller.start();
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
            while (secondCaller.getState() != Thread.State.WAITING && System.nanoTime() < deadline) {
                Thread.sleep(1);
            }
            assertThat(secondCaller.getState()).isEqualTo(Thread.State.WAITING);
        } finally {
            respond.countDown();
        }
        assertThat(first.get(5, TimeUnit.SECONDS).getRefreshToken()).isEqualTo("new-rt");
        assertThat(second.get(5, TimeUnit.SECONDS).getRefreshToken()).isEqualTo("new-rt");
        assertThat(posts.get()).isEqualTo(1);
    }

    @Test
    void getUserInfo_sendsBearerTokenAndParsesProfile() {
        transport.withGetResponse(USERINFO_ENDPOINT, "{"
                + "\"sub\":\"user-123\",\"preferred_username\":\"ada\",\"email\":\"ada@example.com\""
                + "}");

        UserInfo userInfo = client.getUserInfo("some-access-token");

        assertThat(userInfo.getSub()).isEqualTo("user-123");
        assertThat(userInfo.getPreferredUsername()).isEqualTo("ada");
        assertThat(transport.lastBearerToken).isEqualTo("some-access-token");
    }

    @Test
    void buildLogoutUrl_includesHintAndRedirect() {
        String url = client.buildLogoutUrl("id-token-value", "https://app.example.com/bye");

        assertThat(url).startsWith(END_SESSION_ENDPOINT + "?");
        assertThat(url).contains("id_token_hint=id-token-value");
        assertThat(url).contains("post_logout_redirect_uri=https%3A%2F%2Fapp.example.com%2Fbye");
    }

    @Test
    void buildLogoutUrl_omitsNullParams() {
        String url = client.buildLogoutUrl(null, null);

        assertThat(url).isEqualTo(END_SESSION_ENDPOINT);
    }
}
