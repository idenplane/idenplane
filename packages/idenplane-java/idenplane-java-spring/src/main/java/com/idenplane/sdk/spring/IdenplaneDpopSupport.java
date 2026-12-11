package com.idenplane.sdk.spring;

import com.idenplane.sdk.DpopValidationException;
import com.idenplane.sdk.DpopVerifier;
import com.nimbusds.jwt.SignedJWT;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.oauth2.core.ClaimAccessor;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.core.OAuth2Token;
import org.springframework.security.oauth2.jwt.DPoPProofContext;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtDecoderFactory;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/** Adapts the core verifier to Spring Security's opt-in servlet DPoP support. */
public final class IdenplaneDpopSupport implements JwtDecoderFactory<DPoPProofContext> {

    private final DpopVerifier verifier;

    public IdenplaneDpopSupport(DpopVerifier verifier) {
        this.verifier = Objects.requireNonNull(verifier);
    }

    @Override
    public JwtDecoder createDecoder(DPoPProofContext context) {
        OAuth2Token accessToken = context.getAccessToken();
        if (!(accessToken instanceof ClaimAccessor claims) || !"Bearer".equals(claims.getClaims().get("typ"))) {
            throw new OAuth2AuthenticationException(new OAuth2Error("invalid_token"));
        }
        Object confirmation = claims.getClaims().get("cnf");
        return proof -> {
            SignedJWT jwt = verifier.verify(accessToken.getTokenValue(), confirmation, context.getMethod(),
                    context.getTargetUri(), List.of(proof));
            Map<String, Object> proofClaims = jwt.getPayload().toJSONObject();
            Instant issuedAt = Instant.ofEpochSecond(((Number) proofClaims.get("iat")).longValue());
            return new Jwt(proof, issuedAt, null, jwt.getHeader().toJSONObject(), proofClaims);
        };
    }

    /** The HTTP 401 challenge for a failure from Spring's DPoP authentication filter. */
    public String getWwwAuthenticate(AuthenticationException failure) {
        if (failure.getCause() instanceof DpopValidationException dpop) {
            return dpop.getWwwAuthenticate();
        }
        String error = "invalid_token";
        if (failure instanceof OAuth2AuthenticationException oauth) {
            String code = oauth.getError().getErrorCode();
            if ("invalid_request".equals(code) || "invalid_dpop_proof".equals(code)) {
                error = code;
            }
        }
        return "DPoP error=\"" + error + "\", algs=\"" + DpopVerifier.ALGORITHMS + "\"";
    }
}
