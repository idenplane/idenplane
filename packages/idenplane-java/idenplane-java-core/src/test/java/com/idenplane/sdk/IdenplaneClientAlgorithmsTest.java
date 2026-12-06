package com.idenplane.sdk;

import com.idenplane.sdk.models.TokenClaims;
import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.ECDSASigner;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jose.jwk.Curve;
import com.nimbusds.jose.jwk.ECKey;
import com.nimbusds.jose.jwk.JWK;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.OctetKeyPair;
import com.nimbusds.jose.jwk.gen.ECKeyGenerator;
import com.nimbusds.jose.util.Base64URL;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PrivateKey;
import java.security.Signature;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * A realm can sign with ES256 (EC P-256) and EdDSA (Ed25519, RFC 8037) as well as RS256: the
 * client verifies each with the published key its kid names, and refuses a key that does not fit
 * the token's algorithm. Keys are generated per test; Ed25519 signatures come from the JDK.
 */
class IdenplaneClientAlgorithmsTest {

    private static final String ISSUER = "https://idenplane.test/realms/test-realm";
    private static final String CLIENT_ID = "my-client";
    private static final String JWKS_URI = ISSUER + "/protocol/openid-connect/certs";
    private static final String DISCOVERY_URL = ISSUER + "/.well-known/openid-configuration";
    private static final Instant NOW = Instant.parse("2026-12-06T12:00:00Z");

    private TestTokens rsa;
    private ECKey ec;
    private EdKey ed;
    private IdenplaneClient client;

    /** An Ed25519 key pair: the JDK private key and its public JWK. */
    private record EdKey(PrivateKey privateKey, OctetKeyPair publicJwk) {
    }

    @BeforeEach
    void setUp() throws Exception {
        rsa = TestTokens.generate();
        ec = new ECKeyGenerator(Curve.P_256).keyID("ec-key").algorithm(JWSAlgorithm.ES256).generate();
        ed = generateEd25519("ed-key");
        String jwks = new JWKSet(List.<JWK>of(
                rsa.rsaJwk.toPublicJWK(), ec.toPublicJWK(), ed.publicJwk())).toString();
        FakeHttpTransport transport = new FakeHttpTransport()
                .withGetResponse(DISCOVERY_URL, "{"
                        + "\"issuer\":\"" + ISSUER + "\","
                        + "\"jwks_uri\":\"" + JWKS_URI + "\""
                        + "}")
                .withGetResponse(JWKS_URI, jwks);
        client = IdenplaneClient.builder(ISSUER, CLIENT_ID)
                .transport(transport)
                .clock(Clock.fixed(NOW, ZoneOffset.UTC))
                .build();
    }

    private static EdKey generateEd25519(String kid) throws GeneralSecurityException {
        KeyPair pair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        byte[] spki = pair.getPublic().getEncoded();
        byte[] x = Arrays.copyOfRange(spki, spki.length - 32, spki.length);
        OctetKeyPair jwk = new OctetKeyPair.Builder(Curve.Ed25519, Base64URL.encode(x))
                .keyID(kid)
                .algorithm(JWSAlgorithm.EdDSA)
                .build();
        return new EdKey(pair.getPrivate(), jwk);
    }

    private static JWTClaimsSet claims(String typ) {
        return new JWTClaimsSet.Builder()
                .claim("iss", ISSUER)
                .claim("sub", "user-123")
                .claim("aud", CLIENT_ID)
                .claim("azp", CLIENT_ID)
                .claim("typ", typ)
                .claim("iat", NOW.getEpochSecond())
                .claim("exp", NOW.plusSeconds(300).getEpochSecond())
                .build();
    }

    private String signEs256(JWTClaimsSet claims, ECKey key, String kid) throws JOSEException {
        SignedJWT jwt = new SignedJWT(new JWSHeader.Builder(JWSAlgorithm.ES256).keyID(kid).build(), claims);
        jwt.sign(new ECDSASigner(key));
        return jwt.serialize();
    }

    /** An EdDSA JWS signed with the JDK (Nimbus's Ed25519 signer needs Google Tink). */
    private static String signEdDsa(JWTClaimsSet claims, PrivateKey key, String kid)
            throws GeneralSecurityException {
        Base64URL header = new JWSHeader.Builder(JWSAlgorithm.EdDSA).keyID(kid).build().toBase64URL();
        Base64URL payload = Base64URL.encode(claims.toString().getBytes(StandardCharsets.UTF_8));
        Signature signer = Signature.getInstance("Ed25519");
        signer.initSign(key);
        signer.update((header + "." + payload).getBytes(StandardCharsets.US_ASCII));
        return header + "." + payload + "." + Base64URL.encode(signer.sign());
    }

    @Test
    void validatesAnEs256IdToken() throws Exception {
        TokenClaims claims = client.validateIdToken(signEs256(claims("ID"), ec, "ec-key"));

        assertThat(claims.getSub()).isEqualTo("user-123");
        assertThat(claims.getTyp()).isEqualTo("ID");
    }

    @Test
    void validatesAnEdDsaAccessToken() throws Exception {
        TokenClaims claims = client.validateAccessToken(signEdDsa(claims("Bearer"), ed.privateKey(), "ed-key"));

        assertThat(claims.getSub()).isEqualTo("user-123");
        assertThat(claims.getTyp()).isEqualTo("Bearer");
    }

    @Test
    void stillValidatesRs256() {
        assertThat(client.validateIdToken(rsa.sign(claims("ID"))).getTyp()).isEqualTo("ID");
    }

    @Test
    void rejectsAnEs256TokenSignedByAnUnpublishedKey() throws Exception {
        ECKey stranger = new ECKeyGenerator(Curve.P_256).generate();
        String forged = signEs256(claims("ID"), stranger, "ec-key");

        assertThatThrownBy(() -> client.validateIdToken(forged))
                .isInstanceOf(TokenValidationException.class)
                .hasMessageContaining("signature");
    }

    @Test
    void rejectsAnEdDsaTokenSignedByAnUnpublishedKey() throws Exception {
        EdKey stranger = generateEd25519("ed-key");
        String forged = signEdDsa(claims("ID"), stranger.privateKey(), "ed-key");

        assertThatThrownBy(() -> client.validateIdToken(forged))
                .isInstanceOf(TokenValidationException.class)
                .hasMessageContaining("signature");
    }

    @Test
    void rejectsATokenWhoseAlgorithmDoesNotFitTheKeyItsKidNames() throws Exception {
        // A valid ES256 signature, but the kid names the realm's Ed25519 key.
        String token = signEs256(claims("ID"), ec, "ed-key");

        assertThatThrownBy(() -> client.validateIdToken(token))
                .isInstanceOf(TokenValidationException.class)
                .hasMessageContaining("ed-key");
    }

    @Test
    void rejectsAnRs256TokenNamingTheEcKey() throws Exception {
        SignedJWT jwt = new SignedJWT(new JWSHeader.Builder(JWSAlgorithm.RS256).keyID("ec-key").build(),
                claims("ID"));
        jwt.sign(new RSASSASigner(rsa.rsaJwk));

        assertThatThrownBy(() -> client.validateIdToken(jwt.serialize()))
                .isInstanceOf(TokenValidationException.class)
                .hasMessageContaining("ec-key");
    }

    @Test
    void rejectsEs384() throws Exception {
        ECKey p384 = new ECKeyGenerator(Curve.P_384).keyID("ec-key").generate();
        SignedJWT jwt = new SignedJWT(new JWSHeader.Builder(JWSAlgorithm.ES384).keyID("ec-key").build(),
                claims("ID"));
        jwt.sign(new ECDSASigner(p384));

        assertThatThrownBy(() -> client.validateIdToken(jwt.serialize()))
                .isInstanceOf(TokenValidationException.class)
                .hasMessageContaining("algorithm");
    }
}
