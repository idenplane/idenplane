package com.idenplane.sdk.spring;

import com.idenplane.sdk.DpopValidationException;
import com.idenplane.sdk.DpopVerifier;
import com.nimbusds.jose.JOSEObjectType;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.ECDSASigner;
import com.nimbusds.jose.jwk.Curve;
import com.nimbusds.jose.jwk.gen.ECKeyGenerator;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import org.junit.jupiter.api.Test;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.jwt.DPoPProofContext;
import org.springframework.security.oauth2.jwt.Jwt;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Date;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;

class IdenplaneDpopSupportTest {

    private static final Instant NOW = Instant.parse("2026-08-03T12:00:00Z");
    private static final String URI = "https://api.example/orders";
    private static final String TOKEN = "Kz~8mXK1EalYznwH-LC-1fBAo.4Ljp~zsPE_NeO.gxU";

    private final IdenplaneDpopSupport support = new IdenplaneDpopSupport(
            new DpopVerifier(Clock.fixed(NOW, ZoneOffset.UTC), 60));

    @Test
    void decoderUsesSharedReplayCacheAndAdvertisesSupportedAlgorithms() throws Exception {
        var key = new ECKeyGenerator(Curve.P_256).generate();
        Jwt accessToken = Jwt.withTokenValue(TOKEN).header("alg", "RS256").claim("typ", "Bearer")
                .claim("cnf", Map.of("jkt", key.computeThumbprint().toString())).build();
        SignedJWT proof = new SignedJWT(new JWSHeader.Builder(JWSAlgorithm.ES256)
                .type(new JOSEObjectType("dpop+jwt")).jwk(key.toPublicJWK()).build(),
                new JWTClaimsSet.Builder().jwtID("proof-1").issueTime(Date.from(NOW))
                        .claim("htm", "GET").claim("htu", URI)
                        .claim("ath", "fUHyO2r2Z3DZ53EsNrWBb0xWXoaNy59IiKCAqksmQEo").build());
        proof.sign(new ECDSASigner(key));
        String serialized = proof.serialize();
        var context = DPoPProofContext.withDPoPProof(serialized).accessToken(accessToken)
                .method("GET").targetUri(URI).build();

        Jwt verified = support.createDecoder(context).decode(serialized);
        assertThat(verified.getId()).isEqualTo("proof-1");
        assertThat(verified.getIssuedAt()).isEqualTo(NOW);
        DpopValidationException replay = assertThrows(DpopValidationException.class,
                () -> support.createDecoder(context).decode(serialized));
        var failure = new OAuth2AuthenticationException(new OAuth2Error("invalid_dpop_proof"), replay);
        assertThat(support.getWwwAuthenticate(failure))
                .startsWith("DPoP error=\"invalid_dpop_proof\"")
                .contains("algs=\"" + DpopVerifier.ALGORITHMS + "\"");
    }

    @Test
    void rejectsIdTokenAndFormatsAuthenticationErrors() {
        Jwt accessToken = Jwt.withTokenValue(TOKEN).header("alg", "RS256").claim("typ", "ID").build();
        var context = DPoPProofContext.withDPoPProof("proof").accessToken(accessToken)
                .method("GET").targetUri(URI).build();

        var invalidToken = assertThrows(OAuth2AuthenticationException.class, () -> support.createDecoder(context));
        assertThat(support.getWwwAuthenticate(invalidToken)).startsWith("DPoP error=\"invalid_token\"");
        var invalidRequest = new OAuth2AuthenticationException(new OAuth2Error("invalid_request"));
        assertThat(support.getWwwAuthenticate(invalidRequest)).startsWith("DPoP error=\"invalid_request\"");
    }
}
