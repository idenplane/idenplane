package com.idenplane.sdk;

/** A rejected DPoP presentation. Send its challenge with HTTP 401. */
public final class DpopValidationException extends TokenValidationException {

    private final String error;

    DpopValidationException(String error, String message) {
        super(message);
        this.error = error;
    }

    public String getError() {
        return error;
    }

    public String getWwwAuthenticate() {
        return "DPoP error=\"" + error + "\", error_description=\"" + getMessage() + "\", algs=\""
                + DpopVerifier.ALGORITHMS + "\"";
    }
}
