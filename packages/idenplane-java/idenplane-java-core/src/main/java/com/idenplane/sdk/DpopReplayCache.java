package com.idenplane.sdk;

import java.time.Instant;

/** Replay protection for DPoP proofs. Implementations must be safe to share across requests. */
@FunctionalInterface
public interface DpopReplayCache {

    /**
     * Atomically records a key thumbprint and proof ID. Returns false if the pair was already
     * recorded. Keep the pair through {@code expiresAt}, the last instant the proof can pass
     * the verifier's time check. {@code now} is the verifier's current time.
     */
    boolean claim(String thumbprint, String proofId, Instant now, Instant expiresAt);
}
