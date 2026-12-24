package provider

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/hashicorp/terraform-plugin-framework/types"
	"github.com/idenplane/terraform-provider-idenplane/client"
)

func TestMapClientSettingsSince019_SendsOnlyWhatIsConfigured(t *testing.T) {
	ctx := context.Background()
	audiences, _ := types.ListValueFrom(ctx, types.StringType, []string{"orders-api"})
	plan := ClientResourceModel{
		BaseURL:                types.StringValue("https://app.example.com"),
		ResourceIdentifier:     types.StringUnknown(),
		PolicyEnforcementMode:  types.StringValue("ENFORCING"),
		TokenExchangeAudiences: audiences,
		JwksURI:                types.StringValue(""),
		Jwks:                   types.StringNull(),
	}
	var out client.ClientSettingsSince019
	if diags := mapClientSettingsSince019(ctx, plan, &out); diags.HasError() {
		t.Fatalf("unexpected diagnostics: %v", diags)
	}
	body, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]interface{}
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatal(err)
	}
	want := map[string]interface{}{
		"baseUrl":                "https://app.example.com",
		"policyEnforcementMode":  "ENFORCING",
		"tokenExchangeAudiences": []interface{}{"orders-api"},
		"jwksUri":                nil, // "" removes it
	}
	if len(got) != len(want) {
		t.Fatalf("got %s, want the keys of %v", body, want)
	}
	for k, v := range want {
		gv, ok := got[k]
		if !ok {
			t.Fatalf("missing %s in %s", k, body)
		}
		if gb, _ := json.Marshal(gv); string(gb) != mustJSON(v) {
			t.Errorf("%s = %s, want %s", k, gb, mustJSON(v))
		}
	}
}

func TestMapClientSettingsSince019_APIScopes(t *testing.T) {
	ctx := context.Background()
	for _, required := range []bool{true, false} {
		names := []string{}
		if required {
			names = []string{"orders:read"}
		}
		scopes, _ := types.SetValueFrom(ctx, types.StringType, names)
		plan := ClientResourceModel{APIScopes: scopes, RequireAPIScope: types.BoolValue(required)}
		var out client.ClientSettingsSince019
		if diags := mapClientSettingsSince019(ctx, plan, &out); diags.HasError() {
			t.Fatal(diags)
		}
		body := mustJSON(out)
		want := mustJSON(map[string]interface{}{"apiScopes": names, "requireApiScope": required})
		if !sameJSON(body, want) {
			t.Errorf("got %s, want %s", body, want)
		}
		var data client.Client
		if err := json.Unmarshal([]byte(body), &data); err != nil {
			t.Fatal(err)
		}
		var state ClientResourceModel
		mapClientToState(ctx, &data, &state)
		if !state.APIScopes.Equal(scopes) || !state.RequireAPIScope.Equal(plan.RequireAPIScope) {
			t.Errorf("unexpected API settings for %s", body)
		}
	}
}

func TestMapClientSettingsSince019_EmptyValuesRemove(t *testing.T) {
	ctx := context.Background()
	empty, _ := types.ListValueFrom(ctx, types.StringType, []string{})
	plan := ClientResourceModel{
		BaseURL:                types.StringValue(""),
		ResourceIdentifier:     types.StringValue(""),
		TokenExchangeAudiences: empty,
		Jwks:                   types.StringValue(""),
	}
	var out client.ClientSettingsSince019
	mapClientSettingsSince019(ctx, plan, &out)
	body, _ := json.Marshal(out)
	const want = `{"baseUrl":"","resourceIdentifier":"","tokenExchangeAudiences":[],"jwks":null}`
	if string(body) != want {
		t.Errorf("got %s, want %s", body, want)
	}
}

func TestMapClientSettingsSince019_RefusesJwksThatIsNotJSON(t *testing.T) {
	plan := ClientResourceModel{Jwks: types.StringValue("{not json")}
	var out client.ClientSettingsSince019
	if diags := mapClientSettingsSince019(context.Background(), plan, &out); !diags.HasError() {
		t.Fatal("expected an error for a JWK Set that is not JSON")
	}
}

func TestMapClientToState_ReadsTheNewSettings(t *testing.T) {
	ctx := context.Background()
	base := "https://app.example.com"
	var data client.Client
	if err := json.Unmarshal([]byte(`{
		"id": "c1", "clientId": "web", "clientType": "CONFIDENTIAL",
		"baseUrl": "https://app.example.com", "resourceIdentifier": null,
		"policyEnforcementMode": "PERMISSIVE",
		"tokenExchangeAudiences": ["a", "b"],
		"jwksUri": null,
		"jwks": {"keys": [{"kty": "EC", "kid": "k1"}]}
	}`), &data); err != nil {
		t.Fatal(err)
	}
	// The configured JWK Set, with its keys in another order.
	state := ClientResourceModel{Jwks: types.StringValue(`{"keys":[{"kid":"k1","kty":"EC"}]}`)}
	mapClientToState(ctx, &data, &state)

	if state.BaseURL.ValueString() != base {
		t.Errorf("base_url = %q", state.BaseURL.ValueString())
	}
	if state.ResourceIdentifier.ValueString() != "" || state.JwksURI.ValueString() != "" {
		t.Errorf("unset settings should read as empty strings")
	}
	if state.PolicyEnforcementMode.ValueString() != "PERMISSIVE" {
		t.Errorf("policy_enforcement_mode = %q", state.PolicyEnforcementMode.ValueString())
	}
	var audiences []string
	state.TokenExchangeAudiences.ElementsAs(ctx, &audiences, false)
	if len(audiences) != 2 || audiences[0] != "a" || audiences[1] != "b" {
		t.Errorf("token_exchange_audiences = %v", audiences)
	}
	if state.Jwks.ValueString() != `{"keys":[{"kid":"k1","kty":"EC"}]}` {
		t.Errorf("the configured jwks text should be kept, got %s", state.Jwks.ValueString())
	}

	// Without a configured value (import), the server's JSON is used, and a
	// client without the newer settings reads DISABLED and no audiences.
	var fresh ClientResourceModel
	mapClientToState(ctx, &data, &fresh)
	if !sameJSON(fresh.Jwks.ValueString(), `{"keys":[{"kty":"EC","kid":"k1"}]}`) {
		t.Errorf("jwks = %s", fresh.Jwks.ValueString())
	}
	var old client.Client
	json.Unmarshal([]byte(`{"id": "c2", "clientId": "old"}`), &old)
	var oldState ClientResourceModel
	mapClientToState(ctx, &old, &oldState)
	if oldState.PolicyEnforcementMode.ValueString() != "DISABLED" || oldState.Jwks.ValueString() != "" {
		t.Errorf("defaults: mode %q, jwks %q", oldState.PolicyEnforcementMode.ValueString(), oldState.Jwks.ValueString())
	}
}

func mustJSON(v interface{}) string {
	b, _ := json.Marshal(v)
	return string(b)
}
