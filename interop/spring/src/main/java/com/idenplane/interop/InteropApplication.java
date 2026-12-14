package com.idenplane.interop;

import java.time.Duration;
import java.util.Map;
import java.util.Objects;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.MediaType;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.oauth2.client.OAuth2AuthorizeRequest;
import org.springframework.security.oauth2.client.OAuth2AuthorizedClientManager;
import org.springframework.security.oauth2.client.OAuth2AuthorizedClientProviderBuilder;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.oauth2.client.oidc.web.logout.OidcClientInitiatedLogoutSuccessHandler;
import org.springframework.security.oauth2.client.registration.ClientRegistrationRepository;
import org.springframework.security.oauth2.client.web.DefaultOAuth2AuthorizedClientManager;
import org.springframework.security.oauth2.client.web.HttpSessionOAuth2AuthorizedClientRepository;
import org.springframework.security.oauth2.client.web.OAuth2AuthorizedClientRepository;
import org.springframework.security.oauth2.core.oidc.user.OidcUser;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClient;
import org.springframework.web.util.HtmlUtils;

@SpringBootApplication
public class InteropApplication {
    public static void main(String[] args) {
        SpringApplication.run(InteropApplication.class, args);
    }

    @Bean
    OAuth2AuthorizedClientRepository authorizedClients() {
        return new HttpSessionOAuth2AuthorizedClientRepository();
    }

    @Bean
    SecurityFilterChain applicationSecurity(HttpSecurity http, ClientRegistrationRepository registrations,
                                            OAuth2AuthorizedClientRepository clients) throws Exception {
        var logout = new OidcClientInitiatedLogoutSuccessHandler(registrations);
        logout.setPostLogoutRedirectUri("{baseUrl}/signed-out");
        return http.authorizeHttpRequests(auth -> auth.requestMatchers("/signed-out").permitAll()
                        .anyRequest().authenticated())
                .oauth2Login(login -> login.authorizedClientRepository(clients))
                .logout(config -> config.logoutSuccessHandler(logout))
                .build();
    }

    @Bean
    OAuth2AuthorizedClientManager authorizedClientManager(ClientRegistrationRepository registrations,
                                                           OAuth2AuthorizedClientRepository clients) {
        var manager = new DefaultOAuth2AuthorizedClientManager(registrations, clients);
        manager.setAuthorizedClientProvider(OAuth2AuthorizedClientProviderBuilder.builder()
                .refreshToken(config -> config.clockSkew(Duration.ZERO))
                .build());
        return manager;
    }
}

@RestController
class SessionPages {
    private final OAuth2AuthorizedClientManager clients;
    private final RestClient http = RestClient.create();

    SessionPages(OAuth2AuthorizedClientManager clients) {
        this.clients = clients;
    }

    @GetMapping(value = "/", produces = MediaType.TEXT_HTML_VALUE)
    String session(OAuth2AuthenticationToken authentication, HttpServletRequest request) {
        var user = (OidcUser) authentication.getPrincipal();
        var groups = user.getClaimAsStringList("groups");
        var csrf = (CsrfToken) request.getAttribute(CsrfToken.class.getName());
        return """
                <!doctype html>
                <html lang="en"><title>Spring OIDC session</title>
                <h1>Spring OIDC session</h1>
                <dl>
                  <dt>Subject</dt><dd>%s</dd>
                  <dt>Email</dt><dd>%s</dd>
                  <dt>Groups</dt><dd>%s</dd>
                </dl>
                <a href="/token">UserInfo</a>
                <form action="/logout" method="post">
                  <input type="hidden" name="%s" value="%s">
                  <button type="submit">Sign out</button>
                </form>
                </html>
                """.formatted(escape(user.getSubject()), escape(user.getEmail()),
                escape(groups == null ? "" : String.join(", ", groups)),
                escape(csrf.getParameterName()), escape(csrf.getToken()));
    }

    @GetMapping("/token")
    TokenPage token(OAuth2AuthenticationToken authentication) {
        var request = OAuth2AuthorizeRequest.withClientRegistrationId(authentication.getAuthorizedClientRegistrationId())
                .principal(authentication)
                .build();
        var client = Objects.requireNonNull(clients.authorize(request), "No authorized OIDC client in this session");
        var accessToken = client.getAccessToken();
        var userinfo = http.get()
                .uri(client.getClientRegistration().getProviderDetails().getUserInfoEndpoint().getUri())
                .headers(headers -> headers.setBearerAuth(accessToken.getTokenValue()))
                .retrieve()
                .body(new ParameterizedTypeReference<Map<String, Object>>() {});
        // In milliseconds: Spring refreshes the token only once this instant has
        // passed (no clock skew), and the test waits for it.
        return new TokenPage(accessToken.getExpiresAt().toEpochMilli(), userinfo);
    }

    @GetMapping(value = "/signed-out", produces = MediaType.TEXT_HTML_VALUE)
    String signedOut() {
        return """
                <!doctype html>
                <html lang="en"><title>Signed out</title>
                <h1>Signed out</h1><a href="/login">Sign in</a>
                </html>
                """;
    }

    private static String escape(String value) {
        return HtmlUtils.htmlEscape(Objects.toString(value, ""));
    }

    record TokenPage(long expiresAt, Map<String, Object> userinfo) {}
}
