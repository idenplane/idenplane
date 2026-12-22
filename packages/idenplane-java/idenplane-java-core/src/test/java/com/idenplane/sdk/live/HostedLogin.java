package com.idenplane.sdk.live;

import javax.swing.text.MutableAttributeSet;
import javax.swing.text.html.HTML;
import javax.swing.text.html.HTMLEditorKit;
import javax.swing.text.html.parser.ParserDelegator;
import java.io.IOException;
import java.io.StringReader;
import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.URI;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.assertj.core.api.Assertions.assertThat;

/** One browser session, stopping at the application's callback without opening a listener. */
final class HostedLogin {
    private static final Duration TIMEOUT = Duration.ofSeconds(15);

    private HostedLogin() {}

    static String authorize(String issuer, String authorizationUrl, String username, String password,
                            String redirectUri, String state) throws IOException, InterruptedException {
        var cookies = new CookieManager(null, (uri, cookie) -> {
            // The hosted form sets a Secure CSRF cookie even on localhost. The JDK needs
            // an explicit exception for the loopback HTTP server used in CI.
            if ("http".equals(uri.getScheme()) && Set.of("localhost", "127.0.0.1", "[::1]").contains(uri.getHost())
                    && cookie.getName().startsWith("XSRF-TOKEN-")) {
                cookie.setSecure(false);
            }
            return CookiePolicy.ACCEPT_ORIGINAL_SERVER.shouldAccept(uri, cookie);
        });
        HttpClient browser = HttpClient.newBuilder().cookieHandler(cookies)
                .followRedirects(HttpClient.Redirect.NEVER).build();
        var auth = HttpRequest.newBuilder(URI.create(authorizationUrl)).timeout(TIMEOUT).build();
        String login = issuer + "/login";
        URI page = redirect(browser.send(auth, HttpResponse.BodyHandlers.discarding()), login);

        var response = browser.send(HttpRequest.newBuilder(page).timeout(TIMEOUT).build(),
                HttpResponse.BodyHandlers.ofString(UTF_8));
        assertThat(response.statusCode()).as("GET %s", login).isEqualTo(200);
        Map<String, String> form = hiddenFields(response.body());
        assertThat(form.get("_csrf")).as("login form CSRF token").isNotBlank();
        assertThat(form.get("code_challenge")).as("login form PKCE challenge").isNotBlank();
        assertThat(form.get("code_challenge_method")).isEqualTo("S256");
        form.put("username", username);
        form.put("password", password);
        String body = form.entrySet().stream()
                .map(e -> URLEncoder.encode(e.getKey(), UTF_8) + "=" + URLEncoder.encode(e.getValue(), UTF_8))
                .collect(Collectors.joining("&"));
        var submit = HttpRequest.newBuilder(URI.create(login)).timeout(TIMEOUT)
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString(body)).build();
        URI callback = redirect(browser.send(submit, HttpResponse.BodyHandlers.discarding()), redirectUri);
        assertThat(parameter(callback, "state")).as("callback state").isEqualTo(state);
        String code = parameter(callback, "code");
        assertThat(code).as("callback authorization code").isNotBlank();
        return code;
    }

    private static URI redirect(HttpResponse<?> response, String expected) {
        String path = response.uri().getPath();
        assertThat(response.statusCode()).as("Redirect from %s", path).isEqualTo(302);
        URI target = response.uri().resolve(response.headers().firstValue("Location").orElseThrow());
        assertThat(parameter(target, "error")).as("Error returned by %s", path).isNull();
        assertThat(target.toString().split("\\?", 2)[0]).as("Redirect from %s", path).isEqualTo(expected);
        return target;
    }

    private static String parameter(URI uri, String name) {
        if (uri.getRawQuery() == null) return null;
        for (String pair : uri.getRawQuery().split("&")) {
            String[] parts = pair.split("=", 2);
            if (parts.length == 2 && parts[0].equals(name)) return URLDecoder.decode(parts[1], UTF_8);
        }
        return null;
    }

    // Let the JDK HTML parser decode attribute values and handle arbitrary attribute order.
    private static Map<String, String> hiddenFields(String html) throws IOException {
        Map<String, String> fields = new LinkedHashMap<>();
        new ParserDelegator().parse(new StringReader(html), new HTMLEditorKit.ParserCallback() {
            private boolean inLoginForm;

            @Override
            public void handleStartTag(HTML.Tag tag, MutableAttributeSet attrs, int pos) {
                if (tag == HTML.Tag.FORM) {
                    inLoginForm = "login-form".equals(attrs.getAttribute(HTML.Attribute.ID));
                }
            }

            @Override
            public void handleEndTag(HTML.Tag tag, int pos) {
                if (tag == HTML.Tag.FORM) inLoginForm = false;
            }

            @Override
            public void handleSimpleTag(HTML.Tag tag, MutableAttributeSet attrs, int pos) {
                if (inLoginForm && tag == HTML.Tag.INPUT && "hidden".equals(attrs.getAttribute(HTML.Attribute.TYPE))
                        && attrs.getAttribute(HTML.Attribute.NAME) instanceof String name) {
                    fields.put(name, Objects.toString(attrs.getAttribute(HTML.Attribute.VALUE), ""));
                }
            }
        }, true);
        return fields;
    }
}
