package com.idenplane.sdk.internal;

import com.idenplane.sdk.TokenValidationException;
import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.crypto.ECDSAVerifier;
import com.nimbusds.jose.crypto.RSASSAVerifier;
import com.nimbusds.jose.jwk.Curve;
import com.nimbusds.jose.jwk.ECKey;
import com.nimbusds.jose.jwk.JWK;
import com.nimbusds.jose.jwk.OctetKeyPair;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jwt.SignedJWT;

import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.Set;

/**
 * Checks the signature of a JWT an Idenplane realm signed, with the published key its
 * {@code kid} names.
 *
 * <p>A realm signs with RS256 by default, and with ES256 (EC P-256) or EdDSA (Ed25519, RFC 8037)
 * where the realm or the client chooses them. Only these three are accepted: never {@code none}
 * nor the HMAC family, whatever the token header says, and the key must fit the algorithm (an
 * RSA key for RS256, a P-256 key for ES256, an Ed25519 key for EdDSA) so a token cannot pick a
 * different verification than the key was published for.
 *
 * <p>Ed25519 is verified with the JDK's own provider (Java 15+), so no extra dependency (Nimbus's
 * own Ed25519 verifier needs Google Tink) is needed.
 */
public final class JwsSignatures {

    /** The JWS algorithms an Idenplane realm signs with. */
    public static final Set<JWSAlgorithm> SUPPORTED_ALGORITHMS =
            Set.of(JWSAlgorithm.RS256, JWSAlgorithm.ES256, JWSAlgorithm.EdDSA);

    /** DER prefix of an X.509 SubjectPublicKeyInfo for an Ed25519 key (RFC 8410), before the 32 key bytes. */
    private static final byte[] ED25519_SPKI_PREFIX = {
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00
    };

    private JwsSignatures() {
    }

    /**
     * Verifies {@code jwt}'s signature with {@code key}.
     *
     * @throws TokenValidationException if the algorithm is not supported, the key does not fit
     *                                   it, or the signature is invalid
     */
    public static void verify(SignedJWT jwt, JWK key) {
        JWSAlgorithm alg = jwt.getHeader().getAlgorithm();
        if (!SUPPORTED_ALGORITHMS.contains(alg)) {
            throw new TokenValidationException("Unexpected JWS algorithm: " + alg);
        }
        if (key.getAlgorithm() != null && !key.getAlgorithm().getName().equals(alg.getName())) {
            throw new TokenValidationException(
                    "The signing key " + key.getKeyID() + " is for " + key.getAlgorithm() + ", not " + alg);
        }
        boolean valid;
        try {
            if (JWSAlgorithm.RS256.equals(alg) && key instanceof RSAKey) {
                valid = jwt.verify(new RSASSAVerifier((RSAKey) key));
            } else if (JWSAlgorithm.ES256.equals(alg) && key instanceof ECKey
                    && Curve.P_256.equals(((ECKey) key).getCurve())) {
                valid = jwt.verify(new ECDSAVerifier((ECKey) key));
            } else if (JWSAlgorithm.EdDSA.equals(alg) && key instanceof OctetKeyPair
                    && Curve.Ed25519.equals(((OctetKeyPair) key).getCurve())) {
                valid = verifyEd25519(jwt, (OctetKeyPair) key);
            } else {
                throw new TokenValidationException(
                        "The signing key " + key.getKeyID() + " does not fit the token's algorithm " + alg);
            }
        } catch (JOSEException | GeneralSecurityException e) {
            throw new TokenValidationException("Signature verification failed", e);
        }
        if (!valid) {
            throw new TokenValidationException("Invalid token signature");
        }
    }

    private static boolean verifyEd25519(SignedJWT jwt, OctetKeyPair key) throws GeneralSecurityException {
        return verifyEd25519(ed25519PublicKey(key), jwt.getSigningInput(), jwt.getSignature().decode());
    }

    /**
     * The JDK public key of a public Ed25519 JWK (RFC 8037 §2: {@code kty} OKP, {@code crv}
     * Ed25519, {@code x} the 32 key bytes).
     *
     * @throws TokenValidationException if the JWK is not a well-formed Ed25519 key
     */
    public static PublicKey ed25519PublicKey(OctetKeyPair key) throws GeneralSecurityException {
        byte[] x = key.getDecodedX();
        if (!Curve.Ed25519.equals(key.getCurve()) || x == null || x.length != 32) {
            throw new TokenValidationException("The Ed25519 key " + key.getKeyID() + " is malformed");
        }
        byte[] spki = new byte[ED25519_SPKI_PREFIX.length + x.length];
        System.arraycopy(ED25519_SPKI_PREFIX, 0, spki, 0, ED25519_SPKI_PREFIX.length);
        System.arraycopy(x, 0, spki, ED25519_SPKI_PREFIX.length, x.length);
        return KeyFactory.getInstance("Ed25519").generatePublic(new X509EncodedKeySpec(spki));
    }

    /** Whether {@code signature} is an Ed25519 signature of {@code signingInput} by {@code key}. */
    public static boolean verifyEd25519(PublicKey key, byte[] signingInput, byte[] signature)
            throws GeneralSecurityException {
        Signature verifier = Signature.getInstance("Ed25519");
        verifier.initVerify(key);
        verifier.update(signingInput);
        try {
            return verifier.verify(signature);
        } catch (java.security.SignatureException e) {
            // A signature of the wrong length or encoding: not a valid signature.
            return false;
        }
    }
}
