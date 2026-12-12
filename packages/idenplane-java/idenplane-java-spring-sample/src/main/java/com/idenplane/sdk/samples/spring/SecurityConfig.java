package com.idenplane.sdk.samples.spring;

import com.idenplane.sdk.DpopVerifier;
import com.idenplane.sdk.spring.IdenplaneDpopSupport;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.web.SecurityFilterChain;

/**
 * {@code /public} needs no authentication; everything else needs a valid access token. The
 * {@code JwtDecoder} and {@code JwtAuthenticationConverter} beans come entirely from
 * {@code idenplane-java-spring}'s auto-configuration — nothing OIDC-specific is configured here.
 */
@Configuration
@EnableWebSecurity
public class SecurityConfig {

    @Bean
    public SecurityFilterChain securityFilterChain(HttpSecurity http,
                                                   @Value("${idenplane.dpop-enabled:false}") boolean dpopEnabled)
            throws Exception {
        http.authorizeHttpRequests(authorize -> authorize
                        .requestMatchers("/public").permitAll()
                        .anyRequest().authenticated())
                .oauth2ResourceServer(oauth2 -> {
                    oauth2.jwt(Customizer.withDefaults());
                    if (dpopEnabled) {
                        IdenplaneDpopSupport dpop = new IdenplaneDpopSupport(new DpopVerifier());
                        oauth2.dPoP(proofs -> proofs.dPoPProofVerifierFactory(dpop)
                                .authenticationFailureHandler((request, response, failure) -> {
                                    response.setStatus(401);
                                    response.setHeader("WWW-Authenticate", dpop.getWwwAuthenticate(failure));
                                }));
                    }
                })
                .csrf(csrf -> csrf.disable());
        return http.build();
    }
}
