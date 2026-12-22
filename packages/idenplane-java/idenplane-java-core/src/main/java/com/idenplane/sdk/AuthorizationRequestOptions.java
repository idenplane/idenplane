package com.idenplane.sdk;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * Optional parameters of the authorization request built by
 * {@link IdenplaneClient#buildAuthorizationRequest(String, List, AuthorizationRequestOptions)}.
 *
 * <pre>{@code
 * // Open the login page in the user's language
 * AuthorizationRequestOptions options = AuthorizationRequestOptions.builder()
 *     .uiLocales(request.getLocale().toLanguageTag())
 *     .build();
 * AuthorizationRequest login = client.buildAuthorizationRequest(redirectUri, List.of(), options);
 * }</pre>
 *
 * <p>Instances are immutable.
 */
public final class AuthorizationRequestOptions {

    /**
     * Authorization request parameters the SDK sets itself: {@link Builder#extraParam} refuses
     * them with an {@link IllegalArgumentException}.
     */
    public static final Set<String> PROTECTED_PARAMS = Collections.unmodifiableSet(new LinkedHashSet<>(Arrays.asList(
            "client_id", "redirect_uri", "response_type", "state", "nonce",
            "code_challenge", "code_challenge_method", "scope")));

    private static final AuthorizationRequestOptions NONE = builder().build();

    private final String nonce;
    private final List<String> uiLocales;
    private final String loginHint;
    private final String prompt;
    private final List<String> acrValues;
    private final String idpHint;
    private final Map<String, String> extraParams;

    private AuthorizationRequestOptions(Builder builder) {
        this.nonce = builder.nonce;
        this.uiLocales = builder.uiLocales == null ? null : Collections.unmodifiableList(new ArrayList<>(builder.uiLocales));
        this.loginHint = builder.loginHint;
        this.prompt = builder.prompt;
        this.acrValues = builder.acrValues == null ? null : Collections.unmodifiableList(new ArrayList<>(builder.acrValues));
        this.idpHint = builder.idpHint;
        this.extraParams = Collections.unmodifiableMap(new LinkedHashMap<>(builder.extraParams));
    }

    /** Returns a new builder. */
    public static Builder builder() {
        return new Builder();
    }

    /** Options that add nothing to the request. */
    public static AuthorizationRequestOptions none() {
        return NONE;
    }

    /** The caller's nonce, or {@code null} to generate a fresh nonce for each request. */
    public String getNonce() {
        return nonce;
    }

    /** The {@code ui_locales} languages, or {@code null} when not set. */
    public List<String> getUiLocales() {
        return uiLocales;
    }

    /** The {@code login_hint}, or {@code null}. */
    public String getLoginHint() {
        return loginHint;
    }

    /** The {@code prompt}, or {@code null}. */
    public String getPrompt() {
        return prompt;
    }

    /** The {@code acr_values}, or {@code null}. */
    public List<String> getAcrValues() {
        return acrValues;
    }

    /** The {@code kc_idp_hint}, or {@code null}. */
    public String getIdpHint() {
        return idpHint;
    }

    /** The other parameters, in insertion order. */
    public Map<String, String> getExtraParams() {
        return extraParams;
    }

    /**
     * The optional parameters to add to the request: the extra parameters first, then the named
     * options, which replace an extra parameter of the same name.
     *
     * @param defaultUiLocales the client's {@code ui_locales}, used when this sets none
     */
    Map<String, String> toParams(List<String> defaultUiLocales) {
        Map<String, String> params = new LinkedHashMap<>(extraParams);
        putIfSet(params, "ui_locales", join(uiLocales != null ? uiLocales : defaultUiLocales));
        putIfSet(params, "login_hint", loginHint);
        putIfSet(params, "prompt", prompt);
        putIfSet(params, "acr_values", join(acrValues));
        putIfSet(params, "kc_idp_hint", idpHint);
        return params;
    }

    private static void putIfSet(Map<String, String> params, String key, String value) {
        if (value != null && !value.trim().isEmpty()) {
            params.put(key, value);
        }
    }

    private static String join(List<String> values) {
        if (values == null) {
            return null;
        }
        List<String> kept = new ArrayList<>();
        for (String value : values) {
            if (value != null && !value.trim().isEmpty()) {
                kept.add(value.trim());
            }
        }
        return kept.isEmpty() ? null : String.join(" ", kept);
    }

    /**
     * Builder for {@link AuthorizationRequestOptions}.
     */
    public static final class Builder {
        private String nonce;
        private List<String> uiLocales;
        private String loginHint;
        private String prompt;
        private List<String> acrValues;
        private String idpHint;
        private final Map<String, String> extraParams = new LinkedHashMap<>();

        private Builder() {
        }

        /**
         * Supplies a fresh, unpredictable nonce for one sign-in. By default the SDK generates
         * one each time it builds a request.
         *
         * @throws IllegalArgumentException if the supplied nonce is blank
         */
        public Builder nonce(String nonce) {
            if (nonce != null && nonce.isBlank()) {
                throw new IllegalArgumentException("nonce must not be blank");
            }
            this.nonce = nonce;
            return this;
        }

        /**
         * Language(s) of the hosted login page, most preferred first, sent as space-separated
         * {@code ui_locales} (for example {@code "fr-CA", "fr"}).
         */
        public Builder uiLocales(String... locales) {
            this.uiLocales = locales == null ? null : Arrays.asList(locales);
            return this;
        }

        /** Same as {@link #uiLocales(String...)}. */
        public Builder uiLocales(List<String> locales) {
            this.uiLocales = locales == null ? null : new ArrayList<>(locales);
            return this;
        }

        /** Prefills the username or email on the login page ({@code login_hint}). */
        public Builder loginHint(String loginHint) {
            this.loginHint = loginHint;
            return this;
        }

        /** {@code prompt}: {@code login}, {@code consent}, {@code select_account} or {@code none}. */
        public Builder prompt(String prompt) {
            this.prompt = prompt;
            return this;
        }

        /** Requested authentication context classes ({@code acr_values}). */
        public Builder acrValues(String... acrValues) {
            this.acrValues = acrValues == null ? null : Arrays.asList(acrValues);
            return this;
        }

        /** Alias of an identity provider to send the user to directly ({@code kc_idp_hint}). */
        public Builder idpHint(String idpHint) {
            this.idpHint = idpHint;
            return this;
        }

        /**
         * Any other authorization request parameter. The named options win over an extra
         * parameter of the same name.
         *
         * @throws IllegalArgumentException if {@code name} is one of
         *                                  {@link AuthorizationRequestOptions#PROTECTED_PARAMS}
         */
        public Builder extraParam(String name, String value) {
            Objects.requireNonNull(name, "name");
            if (PROTECTED_PARAMS.contains(name)) {
                throw new IllegalArgumentException("extraParams cannot set \"" + name + "\"; the SDK sets it itself"
                        + ("scope".equals(name) ? " (pass the scopes argument instead)." : "."));
            }
            if (value == null) {
                extraParams.remove(name);
            } else {
                extraParams.put(name, value);
            }
            return this;
        }

        /** Adds every entry of {@code params} with {@link #extraParam(String, String)}. */
        public Builder extraParams(Map<String, String> params) {
            if (params != null) {
                params.forEach(this::extraParam);
            }
            return this;
        }

        public AuthorizationRequestOptions build() {
            return new AuthorizationRequestOptions(this);
        }
    }
}
