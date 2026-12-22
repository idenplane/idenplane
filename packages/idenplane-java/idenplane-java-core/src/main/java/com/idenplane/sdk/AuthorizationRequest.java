package com.idenplane.sdk;

/**
 * One Authorization Code + PKCE sign-in. Redirect the browser to {@link #getUrl()} and keep
 * the state, verifier and nonce together in the user's session until the callback.
 */
public final class AuthorizationRequest {

    private final String url;
    private final String state;
    private final String codeVerifier;
    private final String nonce;

    AuthorizationRequest(String url, String state, String codeVerifier, String nonce) {
        this.url = url;
        this.state = state;
        this.codeVerifier = codeVerifier;
        this.nonce = nonce;
    }

    /** The authorization URL, including the PKCE challenge. */
    public String getUrl() {
        return url;
    }

    /** Check this against the callback's state before exchanging the code. */
    public String getState() {
        return state;
    }

    /** The private PKCE verifier for {@link IdenplaneClient#exchangeAuthorizationCode}. */
    public String getCodeVerifier() {
        return codeVerifier;
    }

    /** The expected nonce for {@link IdenplaneClient#validateIdToken(String, String)}. */
    public String getNonce() {
        return nonce;
    }
}
