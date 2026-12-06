package com.idenplane.sdk.spring;

import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;

/**
 * A minimal real HTTP server serving an OIDC discovery document and JWKS, so
 * {@code NimbusJwtDecoder.withIssuerLocation(...)} performs a real discovery + JWKS fetch
 * against it rather than a mock.
 */
final class LocalOidcServer implements AutoCloseable {

    private final HttpServer server;
    final String issuer;

    private LocalOidcServer(HttpServer server, String issuer) {
        this.server = server;
        this.issuer = issuer;
    }

    static LocalOidcServer start(SpringTestTokens tokens) throws IOException {
        return start(tokens.jwksJson());
    }

    /** Serves this JWKS document (any key types). */
    static LocalOidcServer start(String jwksJson) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        String issuer = "http://127.0.0.1:" + server.getAddress().getPort();

        server.createContext("/.well-known/openid-configuration", exchange -> respond(exchange, "{"
                + "\"issuer\":\"" + issuer + "\","
                + "\"authorization_endpoint\":\"" + issuer + "/protocol/openid-connect/auth\","
                + "\"token_endpoint\":\"" + issuer + "/protocol/openid-connect/token\","
                + "\"jwks_uri\":\"" + issuer + "/protocol/openid-connect/certs\""
                + "}"));
        server.createContext("/protocol/openid-connect/certs", exchange -> respond(exchange, jwksJson));
        server.start();

        return new LocalOidcServer(server, issuer);
    }

    private static void respond(com.sun.net.httpserver.HttpExchange exchange, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().add("Content-Type", "application/json");
        exchange.sendResponseHeaders(200, bytes.length);
        try (OutputStream os = exchange.getResponseBody()) {
            os.write(bytes);
        }
    }

    @Override
    public void close() {
        server.stop(0);
    }
}
