# Idenplane Java SDK

See the [Java SDK guide](../../docs/docs/guides/sdks/java.mdx) for installation, OIDC and framework setup.

## Sign in with Authorization Code and PKCE

`buildAuthorizationRequest` generates fresh state, a PKCE verifier and an OIDC nonce for each sign-in. Store pending requests in a short-lived map in the user's server-side session.

```java
import com.idenplane.sdk.IdenplaneClient;
import java.util.List;

var client = IdenplaneClient.builder(issuer, clientId).build();
var login = client.buildAuthorizationRequest(redirectUri, List.of("profile", "email"));
pendingLogins.put(login.getState(), login);
response.sendRedirect(login.getUrl());

// On callback, consume the request matching the returned state.
var saved = callbackState == null ? null : pendingLogins.remove(callbackState);
if (saved == null) {
    throw new SecurityException("Invalid sign-in state");
}
var tokens = client.exchangeAuthorizationCode(code, redirectUri, saved.getCodeVerifier());
var claims = client.validateIdToken(tokens.getIdToken(), saved.getNonce());
```

Before using any tokens, validate the ID token with the saved nonce. A missing or mismatched nonce raises `TokenValidationException`. The deprecated one-argument validator skips this check.

To supply your own fresh nonce, pass `AuthorizationRequestOptions.builder().nonce(nonce).build()` as the third argument to `buildAuthorizationRequest`. The existing `buildAuthorizationUrl` methods also send a nonce, so remove any code that appends one manually. The reactive client supports the same sign-in methods.

## Verify DPoP-bound access tokens

Enable [DPoP (RFC 9449)](https://www.rfc-editor.org/rfc/rfc9449.html) when building a resource-server client. Reuse one client and verifier across requests so replay protection can recognize a previously seen proof.

```java
import com.idenplane.sdk.DpopValidationException;
import com.idenplane.sdk.DpopVerifier;
import com.idenplane.sdk.IdenplaneClient;
import com.idenplane.sdk.TokenValidationException;

var client = IdenplaneClient.builder("https://id.example.com/realms/acme", "orders-api")
        .dpop(new DpopVerifier())
        .build();

try {
    var claims = client.validateRequest(authorizationHeader, requestMethod, externalRequestUri, dpopHeaders);
    // Use the validated claims.
} catch (DpopValidationException error) {
    response.setStatus(401);
    response.setHeader("WWW-Authenticate", error.getWwwAuthenticate());
} catch (TokenValidationException error) {
    response.setStatus(401);
    response.setHeader("WWW-Authenticate", "Bearer");
}
```

Pass every `DPoP` header value as a `List<String>` and use the absolute request URI visible to the caller. Configure your framework's trusted proxy support if a reverse proxy changes the scheme, host, port or path. Ordinary Bearer tokens still use the same JWT checks. A token bound by `cnf.jkt` requires `Authorization: DPoP <token>` and a matching proof. The token-only `validateAccessToken` method rejects bound tokens.

Proofs can use `ES256`, `ES384`, `EdDSA`, `Ed25519`, `RS256` or `PS256`. By default, their `iat` must be within 60 seconds of the verifier's clock. For deployments with multiple instances, pass a shared `DpopReplayCache` to `new DpopVerifier(Clock.systemUTC(), 60, cache)`. The cache must atomically claim each thumbprint and proof ID through the supplied expiry across all replicas.

For access tokens issued to a resource, set `.acceptedAudiences(List.of("https://api.example.com/orders"))` on the builder. Validation accepts a string audience or an array containing a configured value. Access-token validation defaults to the client ID, which also identifies the intended recipient of ID tokens.

### Jakarta Servlet and JAX-RS

Register `new IdenplaneAuthenticationFilter(client)` or `new IdenplaneContainerRequestFilter(client)` with the DPoP-enabled client above. When configuring the servlet filter in `web.xml`, set its `dpop-enabled` init parameter to `true`. Both filters write the DPoP challenge on authentication failure.

### Reactor

Wrap the client with `ReactiveIdenplaneClient.wrap(client)` and call `validateRequest(authorizationHeader, requestMethod, externalRequestUri, dpopHeaders)`. It returns a `Mono<TokenClaims>` and propagates `DpopValidationException` for your HTTP handler to turn into a 401 with the challenge header.

### Spring Security

Spring Security 7.2's servlet resource server can use the same verifier while continuing to use the configured `JwtDecoder` and role converter.

```java
import com.idenplane.sdk.DpopVerifier;
import com.idenplane.sdk.spring.IdenplaneDpopSupport;
import org.springframework.security.config.Customizer;

var dpop = new IdenplaneDpopSupport(new DpopVerifier());
http.oauth2ResourceServer(oauth2 -> oauth2
        .jwt(Customizer.withDefaults())
        .dPoP(proofs -> proofs.dPoPProofVerifierFactory(dpop)
                .authenticationFailureHandler((request, response, failure) -> {
                    response.setStatus(401);
                    response.setHeader("WWW-Authenticate", dpop.getWwwAuthenticate(failure));
                })));
```

The Spring sample enables this configuration with `idenplane.dpop-enabled=true`. Spring Security's Bearer filter rejects a bound token submitted under the Bearer scheme.
