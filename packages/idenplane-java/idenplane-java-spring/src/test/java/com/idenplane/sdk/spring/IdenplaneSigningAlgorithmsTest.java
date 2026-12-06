package com.idenplane.sdk.spring;

import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.ECDSASigner;
import com.nimbusds.jose.jwk.Curve;
import com.nimbusds.jose.jwk.ECKey;
import com.nimbusds.jose.jwk.JWK;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.OctetKeyPair;
import com.nimbusds.jose.jwk.gen.ECKeyGenerator;
import com.nimbusds.jose.util.Base64URL;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.security.oauth2.jwt.BadJwtException;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;

import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.time.Instant;
import java.util.Arrays;
import java.util.Date;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * A realm can sign with ES256 (EC P-256) and EdDSA (Ed25519, RFC 8037) as well as RS256: the
 * auto-configured decoder verifies tokens signed with each, against a JWKS that publishes all
 * three.
 */
class IdenplaneSigningAlgorithmsTest {

    private static final String CLIENT_ID = "my-client";

    private final ApplicationContextRunner contextRunner =
            new ApplicationContextRunner().withConfiguration(AutoConfigurations.of(IdenplaneAutoConfiguration.class));

    private static JWTClaimsSet claims(String issuer) {
        return new JWTClaimsSet.Builder()
                .claim("iss", issuer)
                .claim("sub", "user-123")
                .claim("aud", CLIENT_ID)
                .claim("typ", "Bearer")
                .issueTime(Date.from(Instant.now()))
                .expirationTime(Date.from(Instant.now().plusSeconds(300)))
                .build();
    }

    @Test
    void decodesEs256AndEdDsaTokens() throws Exception {
        SpringTestTokens rsa = SpringTestTokens.generate();
        ECKey ec = new ECKeyGenerator(Curve.P_256).keyID("ec-key").algorithm(JWSAlgorithm.ES256).generate();
        KeyPair ed = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        byte[] spki = ed.getPublic().getEncoded();
        OctetKeyPair edJwk = new OctetKeyPair.Builder(
                Curve.Ed25519, Base64URL.encode(Arrays.copyOfRange(spki, spki.length - 32, spki.length)))
                .keyID("ed-key")
                .algorithm(JWSAlgorithm.EdDSA)
                .build();
        String jwks = new JWKSet(List.<JWK>of(rsa.rsaJwk.toPublicJWK(), ec.toPublicJWK(), edJwk)).toString();

        try (LocalOidcServer oidc = LocalOidcServer.start(jwks)) {
            SignedJWT es = new SignedJWT(
                    new JWSHeader.Builder(JWSAlgorithm.ES256).keyID("ec-key").build(), claims(oidc.issuer));
            es.sign(new ECDSASigner(ec));
            String esToken = es.serialize();

            // Signed with the JDK: Nimbus's own Ed25519 signer needs Google Tink.
            Base64URL header = new JWSHeader.Builder(JWSAlgorithm.EdDSA).keyID("ed-key").build().toBase64URL();
            Base64URL payload = Base64URL.encode(claims(oidc.issuer).toString().getBytes(StandardCharsets.UTF_8));
            Signature signer = Signature.getInstance("Ed25519");
            signer.initSign(ed.getPrivate());
            signer.update((header + "." + payload).getBytes(StandardCharsets.US_ASCII));
            String edToken = header + "." + payload + "." + Base64URL.encode(signer.sign());

            String rsToken = rsa.sign(claims(oidc.issuer));

            // The same header and claims, signed by an Ed25519 key the realm does not publish.
            Signature stranger = Signature.getInstance("Ed25519");
            stranger.initSign(KeyPairGenerator.getInstance("Ed25519").generateKeyPair().getPrivate());
            stranger.update((header + "." + payload).getBytes(StandardCharsets.US_ASCII));
            String forged = header + "." + payload + "." + Base64URL.encode(stranger.sign());

            contextRunner
                    .withPropertyValues("idenplane.issuer-uri=" + oidc.issuer, "idenplane.client-id=" + CLIENT_ID)
                    .run(context -> {
                        JwtDecoder decoder = context.getBean(JwtDecoder.class);
                        for (String token : List.of(rsToken, esToken, edToken)) {
                            Jwt jwt = decoder.decode(token);
                            assertThat(jwt.getSubject()).isEqualTo("user-123");
                        }
                        assertThatThrownBy(() -> decoder.decode(forged)).isInstanceOf(BadJwtException.class);
                    });
        }
    }
}
