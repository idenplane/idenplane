package com.idenplane.sdk;

import com.idenplane.sdk.internal.JwsSignatures;
import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.jwk.JWK;
import com.nimbusds.jwt.SignedJWT;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.text.ParseException;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.PriorityQueue;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Verifies a proof for an already authenticated access token (RFC 9449 §4.3 and §7.1). */
public final class DpopVerifier {

    public static final String ALGORITHMS = "ES256 ES384 EdDSA Ed25519 RS256 PS256";
    private static final Set<String> PROOF_ALGORITHMS = Set.of(ALGORITHMS.split(" "));
    private static final Pattern COMPACT_JWS = Pattern.compile("[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+");
    private static final Pattern ESCAPE = Pattern.compile("%([0-9a-fA-F]{2})");

    private final Clock clock;
    private final int maxAgeSeconds;
    private final DpopReplayCache replayCache;

    /** Uses a 60-second window and an in-memory replay cache scoped to this verifier. */
    public DpopVerifier() {
        this(Clock.systemUTC(), 60);
    }

    /** Uses an in-memory replay cache with a custom clock and proof window. */
    public DpopVerifier(Clock clock, int maxAgeSeconds) {
        this(clock, maxAgeSeconds, new InMemoryReplayCache());
    }

    /** The same window applies to both past and future proof timestamps. */
    public DpopVerifier(Clock clock, int maxAgeSeconds, DpopReplayCache replayCache) {
        if (maxAgeSeconds < 5 || maxAgeSeconds > 600) {
            throw new IllegalArgumentException("DPoP proof window must be between 5 and 600 seconds");
        }
        this.clock = Objects.requireNonNull(clock);
        this.maxAgeSeconds = maxAgeSeconds;
        this.replayCache = Objects.requireNonNull(replayCache);
    }

    /**
     * Checks a proof against the request and the authenticated token's confirmation claim.
     * The request URI must be the external HTTP(S) URI the client called.
     */
    public SignedJWT verify(String accessToken, Object confirmation, String method, String requestUri,
                            List<String> proofs) {
        String binding = thumbprint(confirmation);
        if (binding == null) {
            throw invalidToken("The access token has no DPoP key binding");
        }
        if (proofs == null || proofs.size() != 1 || proofs.get(0) == null) {
            throw invalidProof("Send exactly one DPoP proof");
        }
        String proof = proofs.get(0).trim();
        if (proof.length() > 8192 || !COMPACT_JWS.matcher(proof).matches()) {
            throw invalidProof("The DPoP proof is not a well-formed JWT");
        }

        SignedJWT jwt;
        String proofThumbprint;
        Map<String, Object> claims;
        try {
            jwt = SignedJWT.parse(proof);
            var header = jwt.getHeader();
            JWSAlgorithm alg = header.getAlgorithm();
            if (header.getType() == null || !"dpop+jwt".equalsIgnoreCase(header.getType().toString())) {
                throw invalidProof("The DPoP proof must have typ dpop+jwt");
            }
            if (!PROOF_ALGORITHMS.contains(alg.getName()) || header.getCriticalParams() != null) {
                throw invalidProof("The DPoP proof has an unsupported JOSE header");
            }
            JWK jwk = header.getJWK();
            if (jwk == null || jwk.isPrivate()) {
                throw invalidProof("The DPoP proof must embed a public JWK");
            }
            JwsSignatures.verifyDpop(jwt, jwk);
            claims = jwt.getPayload().toJSONObject();
            proofThumbprint = jwk.computeThumbprint().toString();
        } catch (DpopValidationException e) {
            throw e;
        } catch (ParseException | JOSEException | RuntimeException e) {
            throw invalidProof("The DPoP proof signature or JWT encoding is invalid");
        }

        if (claims == null || !(claims.get("jti") instanceof String jti) || jti.isEmpty() || jti.length() > 256
                || !(claims.get("htm") instanceof String htm) || !(claims.get("htu") instanceof String htu)
                || !(claims.get("iat") instanceof Number iat)) {
            throw invalidProof("The DPoP proof must carry jti, htm, htu and iat");
        }
        if (!htm.equals(method)) {
            throw invalidProof("The DPoP proof method does not match the request");
        }
        String target = normalizeHtu(requestUri);
        if (target == null || !target.equals(normalizeHtu(htu))) {
            throw invalidProof("The DPoP proof URI does not match the request");
        }

        Instant now = clock.instant().truncatedTo(ChronoUnit.MILLIS);
        double issuedAtMillis = iat.doubleValue() * 1000;
        long windowMillis = maxAgeSeconds * 1000L;
        if (!Double.isFinite(issuedAtMillis) || Math.abs(now.toEpochMilli() - issuedAtMillis) > windowMillis) {
            throw invalidProof("The DPoP proof iat is outside the accepted window");
        }
        if (!accessTokenHash(accessToken).equals(claims.get("ath"))) {
            throw invalidProof("The DPoP proof ath does not match the access token");
        }
        if (!proofThumbprint.equals(binding)) {
            throw invalidToken("The DPoP proof key does not match the access token binding");
        }

        // Round up so the cache retains the entry through the entire acceptance window.
        Instant expiresAt = Instant.ofEpochMilli((long) Math.ceil(issuedAtMillis + windowMillis));
        if (!replayCache.claim(proofThumbprint, jti, now, expiresAt)) {
            throw invalidProof("The DPoP proof has already been used");
        }
        return jwt;
    }

    static String thumbprint(Object confirmation) {
        return confirmation instanceof Map<?, ?> cnf && cnf.get("jkt") instanceof String jkt && !jkt.isEmpty()
                ? jkt : null;
    }

    static DpopValidationException invalidToken(String description) {
        return new DpopValidationException("invalid_token", description);
    }

    private static DpopValidationException invalidProof(String description) {
        return new DpopValidationException("invalid_dpop_proof", description);
    }

    private static String accessTokenHash(String token) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.US_ASCII));
            return Base64.getUrlEncoder().withoutPadding().encodeToString(digest);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is unavailable", e);
        }
    }

    private static String normalizeHtu(String value) {
        if (value == null) {
            return null;
        }
        URI uri;
        try {
            uri = URI.create(value);
        } catch (IllegalArgumentException e) {
            return null;
        }
        if (uri.getHost() == null || uri.getScheme() == null) {
            return null;
        }
        String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
        int defaultPort;
        if ("https".equals(scheme)) {
            defaultPort = 443;
        } else if ("http".equals(scheme)) {
            defaultPort = 80;
        } else {
            return null;
        }
        int port = uri.getPort();
        String authority = uri.getHost().toLowerCase(Locale.ROOT);
        if (port != -1 && port != defaultPort) {
            authority += ":" + port;
        }
        String path = normalizePath(URI.create(uri.toASCIIString()).getRawPath());
        return scheme + "://" + authority + path;
    }

    private static String normalizePath(String path) {
        Matcher escapes = ESCAPE.matcher(path);
        String decoded = escapes.replaceAll(match -> {
            String hex = match.group(1);
            char value = (char) Integer.parseInt(hex, 16);
            if (value >= 'a' && value <= 'z' || value >= 'A' && value <= 'Z'
                    || value >= '0' && value <= '9' || "-._~".indexOf(value) >= 0) {
                return String.valueOf(value);
            }
            return "%" + hex.toUpperCase(Locale.ROOT);
        });
        List<String> segments = new ArrayList<>();
        for (String segment : decoded.split("/", -1)) {
            if ("..".equals(segment)) {
                if (segments.size() > 1) {
                    segments.remove(segments.size() - 1);
                }
            } else if (!".".equals(segment)) {
                segments.add(segment);
            }
        }
        if (decoded.endsWith("/.") || decoded.endsWith("/..")) {
            segments.add("");
        }
        String normalized = String.join("/", segments);
        return normalized.isEmpty() ? "/" : normalized;
    }

    private static final class InMemoryReplayCache implements DpopReplayCache {
        private record Key(String thumbprint, String proofId) {
        }

        private record Entry(Key key, Instant expiresAt) {
        }

        private final Set<Key> claimed = new HashSet<>();
        private final PriorityQueue<Entry> expiration = new PriorityQueue<>(Comparator.comparing(Entry::expiresAt));

        @Override
        public synchronized boolean claim(String thumbprint, String proofId, Instant now, Instant expiresAt) {
            while (!expiration.isEmpty() && expiration.peek().expiresAt().isBefore(now)) {
                claimed.remove(expiration.remove().key());
            }
            Key key = new Key(thumbprint, proofId);
            if (!claimed.add(key)) {
                return false;
            }
            expiration.add(new Entry(key, expiresAt));
            return true;
        }
    }
}
