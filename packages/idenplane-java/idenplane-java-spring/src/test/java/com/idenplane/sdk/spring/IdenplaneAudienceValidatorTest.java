package com.idenplane.sdk.spring;

import org.junit.jupiter.api.Test;
import org.springframework.security.oauth2.core.OAuth2TokenValidatorResult;
import org.springframework.security.oauth2.jwt.Jwt;

import java.time.Instant;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

class IdenplaneAudienceValidatorTest {

    private final IdenplaneAudienceValidator validator = new IdenplaneAudienceValidator("my-client");

    @Test
    void succeedsWhenAudienceContainsClientId() {
        Jwt jwt = jwtWithAudience("my-client");

        OAuth2TokenValidatorResult result = validator.validate(jwt);

        assertThat(result.hasErrors()).isFalse();
    }

    @Test
    void failsWhenAudienceIsDifferentClient() {
        Jwt jwt = jwtWithAudience("some-other-client");

        OAuth2TokenValidatorResult result = validator.validate(jwt);

        assertThat(result.hasErrors()).isTrue();
    }

    @Test
    void acceptsAnyConfiguredAudience() {
        String resource = "https://api.example.com/orders";
        var resourceValidator = new IdenplaneAudienceValidator(List.of("other-api", resource));
        assertThat(resourceValidator.validate(jwtWithAudience("unrelated", resource)).hasErrors()).isFalse();
        assertThat(resourceValidator.validate(jwtWithAudience("my-client")).hasErrors()).isTrue();
    }

    private static Jwt jwtWithAudience(String... audience) {
        return Jwt.withTokenValue("token-value")
                .header("alg", "RS256")
                .subject("user-123")
                .audience(List.of(audience))
                .issuedAt(Instant.now())
                .expiresAt(Instant.now().plusSeconds(300))
                .build();
    }
}
