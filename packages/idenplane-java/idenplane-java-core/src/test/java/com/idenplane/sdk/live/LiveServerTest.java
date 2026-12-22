package com.idenplane.sdk.live;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.idenplane.sdk.IdenplaneClient;
import com.idenplane.sdk.IdenplaneClientException;
import com.idenplane.sdk.PkceUtil;
import com.idenplane.sdk.TokenValidationException;
import com.idenplane.sdk.models.TokenClaims;
import com.idenplane.sdk.models.TokenResponse;
import com.idenplane.sdk.models.UserInfo;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertAll;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/** Run with IDENPLANE_URL and IDENPLANE_ADMIN_TOKEN set, using ./mvnw -pl idenplane-java-core -am -Plive test. */
@Tag("live")
class LiveServerTest {
    private static final String BASE_URL = System.getenv().getOrDefault("IDENPLANE_URL", "")
            .strip().replaceFirst("/+$", "");
    private static final String ADMIN_TOKEN = System.getenv("IDENPLANE_ADMIN_TOKEN");
    private static final String REDIRECT_URI = "http://localhost:65530/callback";
    private static final List<String> SCOPES = List.of("openid", "profile", "email", "offline_access");
    private static final HttpClient HTTP = HttpClient.newHttpClient();
    private static final ObjectMapper JSON = new ObjectMapper();

    private final List<String> realms = new ArrayList<>();
    private final String clientId = "java-client-" + UUID.randomUUID();
    private final String username = "java-user-" + UUID.randomUUID();
    private final String email = username + "@example.com";

    @BeforeAll
    static void requireLiveServer() throws InterruptedException {
        assumeTrue(!BASE_URL.isBlank(), "Set IDENPLANE_URL to run the live Java suite");
        var request = HttpRequest.newBuilder(URI.create(BASE_URL + "/health"))
                .timeout(Duration.ofSeconds(3)).build();
        try {
            int status = HTTP.send(request, HttpResponse.BodyHandlers.discarding()).statusCode();
            assumeTrue(status == 200, "Idenplane /health returned HTTP " + status);
        } catch (IOException e) {
            assumeTrue(false, "Cannot reach Idenplane at " + BASE_URL + " (" + e + ")");
        }
        assertThat(ADMIN_TOKEN).as("IDENPLANE_ADMIN_TOKEN").isNotBlank();
    }

    @Test
    void exchangesAuthorizationCodeOnceAndRefreshesTokens() throws Exception {
        Realm realm = createRealm();
        IdenplaneClient client = realm.client();
        var discovery = client.discover();
        assertThat(discovery.getIssuer()).isEqualTo(realm.issuer());
        assertThat(discovery.getScopesSupported()).containsAll(SCOPES);
        assertThat(discovery.getCodeChallengeMethodsSupported()).contains("S256");

        Grant grant = signIn(realm);
        TokenResponse tokens = grant.exchange(client);
        assertThat(tokens.getTokenType()).isEqualTo("Bearer");
        assertThat(tokens.getIdToken()).isNotBlank();
        assertThat(tokens.getAccessToken()).isNotBlank();
        assertThat(tokens.getRefreshToken()).isNotBlank();

        TokenClaims id = client.validateIdToken(tokens.getIdToken());
        assertThat(id.getSub()).isEqualTo(grant.userId());
        assertThat(id.getAudAsString()).isEqualTo(clientId);
        assertThat(id.getNonce()).isEqualTo(grant.nonce());

        TokenClaims access = client.validateAccessToken(tokens.getAccessToken());
        assertThat(access.getSub()).isEqualTo(grant.userId());
        assertThat(access.getIss()).isEqualTo(realm.issuer());
        UserInfo user = client.getUserInfo(tokens.getAccessToken());
        assertThat(user.getSub()).isEqualTo(grant.userId());
        assertThat(user.getPreferredUsername()).isEqualTo(username);
        assertThat(user.getEmail()).isEqualTo(email);
        assertThat(user.isEmailVerified()).isTrue();

        TokenResponse refreshed = client.refreshToken(tokens.getRefreshToken());
        assertThat(refreshed.getScope()).isNotBlank();
        assertThat(List.of(refreshed.getScope().split(" "))).containsAll(SCOPES);
        TokenClaims fresh = client.validateAccessToken(refreshed.getAccessToken());
        assertThat(fresh.getSub()).isEqualTo(grant.userId());
        assertThat(fresh.getJti()).isNotBlank().isNotEqualTo(access.getJti());
        TokenClaims request = client.validateRequest("Bearer " + refreshed.getAccessToken(),
                "GET", discovery.getUserinfoEndpoint(), List.of());
        assertThat(request.getSub()).isEqualTo(grant.userId());

        // Replaying the code revokes its session, so exercise refresh first.
        assertThatThrownBy(() -> grant.exchange(client))
                .isInstanceOf(IdenplaneClientException.class)
                .hasMessageContaining("HTTP 400").hasMessageContaining("invalid_grant");
    }

    @Test
    void rejectsTamperingAndTokensFromAnotherRealmWithTheSameAudience() throws Exception {
        Realm first = createRealm();
        Realm second = createRealm();
        String token = signIn(second).exchange(second.client()).getAccessToken();
        TokenClaims valid = second.client().validateAccessToken(token);
        assertThat(valid.getIss()).isEqualTo(second.issuer());
        assertThat(valid.getAudAsString()).isEqualTo(clientId);

        // Change a significant base64url character, avoiding unused bits in the final character.
        int signature = token.lastIndexOf('.') + 1;
        String tampered = token.substring(0, signature) + (token.charAt(signature) == 'A' ? 'B' : 'A')
                + token.substring(signature + 1);
        assertAll(
                () -> assertThatThrownBy(() -> second.client().validateAccessToken(tampered))
                        .isInstanceOf(TokenValidationException.class),
                () -> assertThatThrownBy(() -> first.client().validateAccessToken(token))
                        .isInstanceOf(TokenValidationException.class));
    }

    private record Realm(String name, String issuer, IdenplaneClient client) {}

    private Realm createRealm() throws Exception {
        String name = "java-live-" + UUID.randomUUID();
        create("/admin/realms", Map.of("name", name));
        realms.add(name);
        String client = create("/admin/realms/" + name + "/clients", Map.of(
                "clientId", clientId,
                "clientType", "CONFIDENTIAL",
                "redirectUris", List.of(REDIRECT_URI),
                "grantTypes", List.of("authorization_code", "refresh_token")));
        String secret = JSON.readTree(client).path("clientSecret").textValue();
        assertThat(secret).as("clientSecret returned at creation").isNotBlank();
        String issuer = BASE_URL + "/realms/" + name;
        return new Realm(name, issuer, IdenplaneClient.builder(issuer, clientId).clientSecret(secret).build());
    }

    private record Grant(String userId, String nonce, String code, String verifier) {
        TokenResponse exchange(IdenplaneClient client) {
            // The live response includes session_state, an unknown field that broke SDK 1.3.0.
            return client.exchangeAuthorizationCode(code, REDIRECT_URI, verifier);
        }
    }

    private Grant signIn(Realm realm) throws Exception {
        String password = "Test-42!" + UUID.randomUUID();
        String user = create("/admin/realms/" + realm.name() + "/users", Map.of(
                "username", username, "password", password, "email", email, "emailVerified", true));
        String userId = JSON.readTree(user).path("id").textValue();
        assertThat(userId).as("created user ID").isNotBlank();

        String state = UUID.randomUUID().toString();
        String nonce = UUID.randomUUID().toString();
        String verifier = PkceUtil.generateCodeVerifier();
        String url = realm.client().buildAuthorizationUrl(REDIRECT_URI, state,
                PkceUtil.deriveCodeChallenge(verifier), SCOPES);
        // TokenClaims exposes the nonce, but the URL builder reserves it and has no setter.
        String code = HostedLogin.authorize(realm.issuer(), url + "&nonce=" + nonce,
                username, password, REDIRECT_URI, state);
        return new Grant(userId, nonce, code, verifier);
    }

    private static HttpRequest.Builder admin(String path) {
        return HttpRequest.newBuilder(URI.create(BASE_URL + path)).timeout(Duration.ofSeconds(15))
                .header("x-admin-api-key", ADMIN_TOKEN);
    }

    private static String create(String path, Map<String, ?> body) throws IOException, InterruptedException {
        var request = admin(path).header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(JSON.writeValueAsString(body))).build();
        var response = HTTP.send(request, HttpResponse.BodyHandlers.ofString());
        assertThat(response.statusCode()).as("POST %s", path).isEqualTo(201);
        return response.body();
    }

    @AfterEach
    void deleteRealms() {
        // Attempt every deletion even when a previous deletion or part of setup failed.
        assertAll(realms.stream().map(name -> () -> {
            String path = "/admin/realms/" + name;
            var response = HTTP.send(admin(path).DELETE().build(), HttpResponse.BodyHandlers.discarding());
            assertThat(response.statusCode()).as("DELETE %s", path).isEqualTo(204);
        }));
    }
}
