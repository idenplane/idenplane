package com.idenplane.sdk.spring;

import com.idenplane.sdk.internal.JwsSignatures;
import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.JWSVerifier;
import com.nimbusds.jose.KeySourceException;
import com.nimbusds.jose.jca.JCAContext;
import com.nimbusds.jose.jwk.Curve;
import com.nimbusds.jose.jwk.JWK;
import com.nimbusds.jose.jwk.JWKMatcher;
import com.nimbusds.jose.jwk.JWKSelector;
import com.nimbusds.jose.jwk.KeyType;
import com.nimbusds.jose.jwk.OctetKeyPair;
import com.nimbusds.jose.jwk.source.JWKSource;
import com.nimbusds.jose.proc.JWSKeySelector;
import com.nimbusds.jose.proc.JWSVerificationKeySelector;
import com.nimbusds.jose.proc.JWSVerifierFactory;
import com.nimbusds.jose.proc.SecurityContext;
import com.nimbusds.jose.util.Base64URL;
import com.nimbusds.jwt.proc.ConfigurableJWTProcessor;

import java.security.GeneralSecurityException;
import java.security.Key;
import java.security.PublicKey;
import java.security.interfaces.EdECPublicKey;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Lets the auto-configured decoder verify EdDSA (Ed25519, RFC 8037) tokens, which a realm signs
 * where the realm or the client chooses them.
 *
 * <p>Spring Security picks the accepted algorithms from the RSA and EC keys of the JWKS, and
 * Nimbus verifies Ed25519 only with Google Tink on the classpath. Here an EdDSA token gets the
 * Ed25519 key its {@code kid} names from the same JWKS, and is verified with the JDK's own
 * Ed25519 provider; every other algorithm goes through Spring Security's selection unchanged.
 */
final class IdenplaneEdDsaSupport {

    private IdenplaneEdDsaSupport() {
    }

    static void install(ConfigurableJWTProcessor<SecurityContext> processor) {
        JWSKeySelector<SecurityContext> selector = processor.getJWSKeySelector();
        if (!(selector instanceof JWSVerificationKeySelector<SecurityContext> verificationSelector)) {
            return;
        }
        JWKSource<SecurityContext> source = verificationSelector.getJWKSource();
        processor.setJWSKeySelector((header, context) -> JWSAlgorithm.EdDSA.equals(header.getAlgorithm())
                ? ed25519Keys(source, header, context)
                : selector.selectJWSKeys(header, context));
        processor.setJWSVerifierFactory(new VerifierFactory(processor.getJWSVerifierFactory()));
    }

    private static List<Key> ed25519Keys(JWKSource<SecurityContext> source, JWSHeader header,
                                         SecurityContext context) throws KeySourceException {
        if (header.getKeyID() == null) {
            // Every token a realm signs names its key.
            return List.of();
        }
        JWKMatcher matcher = new JWKMatcher.Builder()
                .keyType(KeyType.OKP)
                .curve(Curve.Ed25519)
                .keyID(header.getKeyID())
                .build();
        List<Key> keys = new ArrayList<>();
        for (JWK jwk : source.get(new JWKSelector(matcher), context)) {
            if (jwk.getAlgorithm() != null && !JWSAlgorithm.EdDSA.getName().equals(jwk.getAlgorithm().getName())) {
                continue;
            }
            try {
                keys.add(JwsSignatures.ed25519PublicKey((OctetKeyPair) jwk));
            } catch (GeneralSecurityException | RuntimeException e) {
                // A malformed key verifies nothing.
            }
        }
        return keys;
    }

    /** The processor's own factory, plus a JDK verifier for EdDSA with an Ed25519 key. */
    private static final class VerifierFactory implements JWSVerifierFactory {

        private final JWSVerifierFactory delegate;

        VerifierFactory(JWSVerifierFactory delegate) {
            this.delegate = delegate;
        }

        @Override
        public JWSVerifier createJWSVerifier(JWSHeader header, Key key) throws JOSEException {
            if (JWSAlgorithm.EdDSA.equals(header.getAlgorithm()) && key instanceof EdECPublicKey) {
                return new Ed25519Verifier((PublicKey) key);
            }
            return delegate.createJWSVerifier(header, key);
        }

        @Override
        public Set<JWSAlgorithm> supportedJWSAlgorithms() {
            Set<JWSAlgorithm> algorithms = new HashSet<>(delegate.supportedJWSAlgorithms());
            algorithms.add(JWSAlgorithm.EdDSA);
            return algorithms;
        }

        @Override
        public JCAContext getJCAContext() {
            return delegate.getJCAContext();
        }
    }

    private static final class Ed25519Verifier implements JWSVerifier {

        private final PublicKey key;
        private final JCAContext jcaContext = new JCAContext();

        Ed25519Verifier(PublicKey key) {
            this.key = key;
        }

        @Override
        public boolean verify(JWSHeader header, byte[] signingInput, Base64URL signature) throws JOSEException {
            if (!JWSAlgorithm.EdDSA.equals(header.getAlgorithm())) {
                return false;
            }
            try {
                return JwsSignatures.verifyEd25519(key, signingInput, signature.decode());
            } catch (GeneralSecurityException e) {
                throw new JOSEException("Ed25519 verification failed", e);
            }
        }

        @Override
        public Set<JWSAlgorithm> supportedJWSAlgorithms() {
            return Set.of(JWSAlgorithm.EdDSA);
        }

        @Override
        public JCAContext getJCAContext() {
            return jcaContext;
        }
    }
}
