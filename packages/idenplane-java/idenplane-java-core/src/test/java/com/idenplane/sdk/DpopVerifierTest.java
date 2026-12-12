package com.idenplane.sdk;

import com.nimbusds.jose.JOSEObjectType;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.ECDSASigner;
import com.nimbusds.jose.crypto.MACSigner;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jose.jwk.Curve;
import com.nimbusds.jose.jwk.ECKey;
import com.nimbusds.jose.jwk.JWK;
import com.nimbusds.jose.jwk.gen.ECKeyGenerator;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertThrows;

class DpopVerifierTest {

    private static final String ISSUER = "https://identity.example/realms/acme";
    private static final String URI = "https://api.example/orders";
    private static final Instant NOW = Instant.parse("2026-08-03T12:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);

    private static TestTokens issuerKey;
    private static ECKey key;
    private static ECKey otherKey;

    @BeforeAll
    static void generateKeys() throws Exception {
        issuerKey = TestTokens.generate();
        key = new ECKeyGenerator(Curve.P_256).generate();
        otherKey = new ECKeyGenerator(Curve.P_256).generate();
    }

    @Test
    void acceptsBoundTokenAndRejectsReplayAndBearerDowngrade() throws Exception {
        IdenplaneClient client = client(new DpopVerifier(CLOCK, 60));
        String token = token(key);
        String proof = proof(token, Map.of("htu", "HTTPS://API.EXAMPLE:443/a/../%6Frders?ignored=1#ignored"));
        String authorization = "dPoP " + token;

        assertThat(client.validateRequest(authorization, "GET", URI + "?page=1", List.of(proof)).getSub())
                .isEqualTo("user-1");
        assertThat(reject(client, authorization, List.of(proof)).getMessage()).contains("already been used");
        assertThat(reject(client, "Bearer " + token, List.of(proof)).getError()).isEqualTo("invalid_token");
        assertThatThrownBy(() -> client.validateAccessToken(token)).isInstanceOf(DpopValidationException.class);
    }

    @Test
    void keepsUnboundBearerTokensWorkingAndRequiresOptInForDpop() throws Exception {
        IdenplaneClient off = client(null);
        String bearer = token(null);
        assertThat(off.validateAccessToken(bearer).getSub()).isEqualTo("user-1");
        assertThat(reject(off, "DPoP " + token(key), List.of()).getMessage()).contains("disabled");
        assertThat(reject(off, "Bearer " + token(key), List.of()).getError()).isEqualTo("invalid_token");

        IdenplaneClient enabled = client(new DpopVerifier(CLOCK, 60));
        assertThat(enabled.validateRequest("Bearer " + bearer, "GET", URI, List.of()).getSub()).isEqualTo("user-1");
        assertThat(reject(enabled, "DPoP " + bearer, List.of()).getError()).isEqualTo("invalid_token");
    }

    @Test
    void rejectsMissingDuplicateOrInvalidProofs() throws Exception {
        IdenplaneClient client = client(new DpopVerifier(CLOCK, 60));
        String token = token(key);
        String authorization = "DPoP " + token;
        String proof = proof(token, Map.of());
        assertThat(reject(client, authorization, List.of()).getWwwAuthenticate())
                .startsWith("DPoP error=\"invalid_dpop_proof\"").contains("algs=\"ES256");
        assertThat(reject(client, authorization, List.of(proof, proof)).getError()).isEqualTo("invalid_dpop_proof");
        assertThat(reject(client, authorization, List.of(proof + ", " + proof)).getError()).isEqualTo("invalid_dpop_proof");
        assertThat(reject(client, authorization, List.of(signed(token, key, otherKey.toPublicJWK(), "dpop+jwt")))
                .getMessage()).contains("signature");
        assertThat(reject(client, authorization, List.of(signed(token, key, key.toPublicJWK(), "JWT")))
                .getMessage()).contains("typ");
        assertThat(reject(client, authorization, List.of(signed(token, key, null, "dpop+jwt")))
                .getMessage()).contains("public JWK");

        SignedJWT symmetric = new SignedJWT(new JWSHeader.Builder(JWSAlgorithm.HS256)
                .type(new JOSEObjectType("dpop+jwt")).build(), claims(token, Map.of()));
        symmetric.sign(new MACSigner(new byte[32]));
        assertThat(reject(client, authorization, List.of(symmetric.serialize())).getMessage()).contains("unsupported");
    }

    @Test
    void validatesMethodUriTimeTokenHashAndBindingBeforeClaimingProofId() throws Exception {
        AtomicInteger claims = new AtomicInteger();
        String expectedThumbprint = key.computeThumbprint().toString();
        IdenplaneClient client = client(new DpopVerifier(CLOCK, 60, (thumbprint, jti, now, until) -> {
            assertThat(thumbprint).isEqualTo(expectedThumbprint);
            assertThat(jti).isEqualTo("proof-1");
            assertThat(now).isEqualTo(NOW);
            assertThat(until).isEqualTo(NOW.plusSeconds(120));
            return claims.incrementAndGet() == 1;
        }));
        String token = token(key);
        String authorization = "DPoP " + token;
        for (Map<String, ?> change : List.of(
                Map.of("htm", "get"), Map.of("htu", "https://api.example//orders"),
                Map.of("htu", "https://api.example/Orders"), Map.of("htu", "https://api.example:8443/orders"),
                Map.of("iat", NOW.minusSeconds(61).getEpochSecond()),
                Map.of("iat", NOW.plusSeconds(61).getEpochSecond()), Map.of("ath", "bad-hash"), Map.of("jti", ""))) {
            assertThat(reject(client, authorization, List.of(proof(token, change))).getError())
                    .isEqualTo("invalid_dpop_proof");
        }
        String otherProof = signed(token, otherKey, otherKey.toPublicJWK(), "dpop+jwt");
        assertThat(reject(client, authorization, List.of(otherProof)).getError()).isEqualTo("invalid_token");
        assertThat(claims).hasValue(0);

        String futureProof = proof(token, Map.of("iat", NOW.plusSeconds(60).getEpochSecond()));
        client.validateRequest(authorization, "GET", URI, List.of(futureProof));
        assertThat(claims).hasValue(1);
        assertThat(reject(client, authorization, List.of(futureProof)).getMessage()).contains("already been used");
    }

    @Test
    void acceptsPs256AndScopesReplayIdsToTheProofKey() throws Exception {
        var rsa = issuerKey.rsaJwk;
        String rsaToken = token(rsa);
        SignedJWT proof = new SignedJWT(new JWSHeader.Builder(JWSAlgorithm.PS256)
                .type(new JOSEObjectType("dpop+jwt")).jwk(rsa.toPublicJWK()).build(), claims(rsaToken, Map.of()));
        proof.sign(new RSASSASigner(rsa));
        IdenplaneClient client = client(new DpopVerifier(CLOCK, 60));

        client.validateRequest("DPoP " + rsaToken, "GET", URI, List.of(proof.serialize()));
        String ecToken = token(key);
        client.validateRequest("DPoP " + ecToken, "GET", URI, List.of(proof(ecToken, Map.of())));
    }

    private IdenplaneClient client(DpopVerifier verifier) {
        String jwks = ISSUER + "/certs";
        IdenplaneClient.Builder builder = IdenplaneClient.builder(ISSUER, "api").clock(CLOCK)
                .transport(new FakeHttpTransport()
                        .withGetResponse(ISSUER + "/.well-known/openid-configuration", "{\"jwks_uri\":\"" + jwks + "\"}")
                        .withGetResponse(jwks, issuerKey.jwksJson()));
        return (verifier == null ? builder : builder.dpop(verifier)).build();
    }

    private String token(JWK binding) throws Exception {
        var claims = new JWTClaimsSet.Builder().issuer(ISSUER).subject("user-1").audience("api")
                .claim("typ", "Bearer").expirationTime(Date.from(NOW.plusSeconds(300)));
        if (binding != null) {
            claims.claim("cnf", Map.of("jkt", binding.computeThumbprint().toString()));
        }
        return issuerKey.sign(claims.build());
    }

    private String proof(String token, Map<String, ?> changes) throws Exception {
        return sign(key, key.toPublicJWK(), "dpop+jwt", claims(token, changes));
    }

    private String signed(String token, ECKey signer, JWK published, String type)
            throws Exception {
        return sign(signer, published, type, claims(token, Map.of()));
    }

    private String sign(ECKey signer, JWK published, String type, JWTClaimsSet claims)
            throws Exception {
        SignedJWT jwt = new SignedJWT(new JWSHeader.Builder(JWSAlgorithm.ES256)
                .type(new JOSEObjectType(type)).jwk(published).build(), claims);
        jwt.sign(new ECDSASigner(signer));
        return jwt.serialize();
    }

    private JWTClaimsSet claims(String token, Map<String, ?> changes) throws Exception {
        byte[] hash = MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.US_ASCII));
        var builder = new JWTClaimsSet.Builder().jwtID("proof-1").claim("htm", "GET").claim("htu", URI)
                .issueTime(Date.from(NOW)).claim("ath", Base64.getUrlEncoder().withoutPadding().encodeToString(hash));
        changes.forEach(builder::claim);
        return builder.build();
    }

    private DpopValidationException reject(IdenplaneClient client, String authorization, List<String> proofs) {
        return assertThrows(DpopValidationException.class,
                () -> client.validateRequest(authorization, "GET", URI, proofs));
    }
}
