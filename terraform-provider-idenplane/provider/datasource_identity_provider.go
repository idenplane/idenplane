// Package provider implements the Terraform provider for Idenplane
package provider

import (
	"context"
	"fmt"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/datasource/schema"
	"github.com/hashicorp/terraform-plugin-framework/types"
	"github.com/idenplane/terraform-provider-idenplane/client"
)

var (
	_ datasource.DataSource              = &IdentityProviderDataSource{}
	_ datasource.DataSourceWithConfigure = &IdentityProviderDataSource{}
)

// IdentityProviderDataSource reads one identity provider.
type IdentityProviderDataSource struct {
	httpClient *client.HTTPClient
}

// IdentityProviderDataSourceModel is the resource's model without the client
// secret, which the API never returns.
type IdentityProviderDataSourceModel struct {
	ID               types.String `tfsdk:"id"`
	RealmID          types.String `tfsdk:"realm_id"`
	Alias            types.String `tfsdk:"alias"`
	DisplayName      types.String `tfsdk:"display_name"`
	Enabled          types.Bool   `tfsdk:"enabled"`
	ProviderType     types.String `tfsdk:"provider_type"`
	ClientID         types.String `tfsdk:"client_id"`
	AuthorizationURL types.String `tfsdk:"authorization_url"`
	TokenURL         types.String `tfsdk:"token_url"`
	UserinfoURL      types.String `tfsdk:"userinfo_url"`
	JwksURL          types.String `tfsdk:"jwks_url"`
	Issuer           types.String `tfsdk:"issuer"`
	DefaultScopes    types.String `tfsdk:"default_scopes"`
	TrustEmail       types.Bool   `tfsdk:"trust_email"`
	LinkOnly         types.Bool   `tfsdk:"link_only"`
	SyncUserProfile  types.Bool   `tfsdk:"sync_user_profile"`
	Saml             types.Object `tfsdk:"saml"`
	SamlSP           types.Object `tfsdk:"saml_sp"`
	CreatedAt        types.String `tfsdk:"created_at"`
	UpdatedAt        types.String `tfsdk:"updated_at"`
}

// NewIdentityProviderDataSource creates a new identity provider data source
func NewIdentityProviderDataSource() datasource.DataSource {
	return &IdentityProviderDataSource{}
}

// Metadata returns the data source metadata (name)
func (d *IdentityProviderDataSource) Metadata(ctx context.Context, req datasource.MetadataRequest, resp *datasource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_identity_provider"
}

// Schema returns the data source schema
func (d *IdentityProviderDataSource) Schema(ctx context.Context, req datasource.SchemaRequest, resp *datasource.SchemaResponse) {
	str := func(desc string) schema.StringAttribute {
		return schema.StringAttribute{MarkdownDescription: desc, Computed: true}
	}
	boolean := func(desc string) schema.BoolAttribute {
		return schema.BoolAttribute{MarkdownDescription: desc, Computed: true}
	}

	resp.Schema = schema.Schema{
		MarkdownDescription: "Reads an identity provider of a realm. The client secret is never returned.",
		Attributes: map[string]schema.Attribute{
			"id":                str("The identity provider's ID."),
			"realm_id":          schema.StringAttribute{MarkdownDescription: "The name of the realm.", Required: true},
			"alias":             schema.StringAttribute{MarkdownDescription: "The identity provider's alias.", Required: true},
			"display_name":      str("The name shown on the sign-in button."),
			"enabled":           boolean("Whether users can sign in with it."),
			"provider_type":     str("`oidc`, `oauth2` or `saml`."),
			"client_id":         str("The client ID Idenplane has at the provider."),
			"authorization_url": str("The provider's authorization endpoint."),
			"token_url":         str("The provider's token endpoint."),
			"userinfo_url":      str("The provider's userinfo endpoint."),
			"jwks_url":          str("The provider's JWKS URL."),
			"issuer":            str("The issuer the provider's ID tokens carry."),
			"default_scopes":    str("The scopes requested."),
			"trust_email":       boolean("Whether the provider's email is treated as verified."),
			"link_only":         boolean("Whether it only links to existing users."),
			"sync_user_profile": boolean("Whether the profile is updated on each sign-in."),
			"saml": schema.SingleNestedAttribute{
				MarkdownDescription: "SAML 2.0 settings, for a `saml` provider.",
				Computed:            true,
				Attributes: map[string]schema.Attribute{
					"entity_id":              str("The identity provider's entity ID."),
					"sso_url":                str("Where sign-in requests are sent."),
					"sso_binding":            str("`redirect` or `post`."),
					"signing_certificates":   schema.ListAttribute{MarkdownDescription: "The signing certificates (PEM).", ElementType: types.StringType, Computed: true},
					"name_id_format":         str("The NameID format."),
					"sign_authn_requests":    boolean("Whether sign-in requests are signed."),
					"want_assertions_signed": boolean("Whether a signed assertion is required."),
					"want_response_signed":   boolean("Whether a signed response is required."),
					"allow_sha1":             boolean("Whether SHA-1 signatures are accepted."),
					"slo_url":                str("The logout URL."),
					"clock_skew_seconds":     schema.Int64Attribute{MarkdownDescription: "Allowed clock difference, in seconds.", Computed: true},
					"subject_attribute":      str("The attribute that identifies the user."),
					"username_source":        str("Where the username comes from."),
					"attributes": schema.SingleNestedAttribute{
						MarkdownDescription: "The SAML attribute names read.",
						Computed:            true,
						Attributes: map[string]schema.Attribute{
							"email":      str("The email attribute."),
							"first_name": str("The first name attribute."),
							"last_name":  str("The last name attribute."),
							"username":   str("The username attribute."),
						},
					},
				},
			},
			"saml_sp": schema.SingleNestedAttribute{
				MarkdownDescription: "Idenplane's endpoints to enter at a SAML identity provider.",
				Computed:            true,
				Attributes: map[string]schema.Attribute{
					"entity_id":    str("Idenplane's entity ID."),
					"acs_url":      str("The assertion consumer service URL."),
					"metadata_url": str("Idenplane's SP metadata URL."),
				},
			},
			"created_at": str("When it was created."),
			"updated_at": str("When it was last changed."),
		},
	}
}

// Configure stores the provider's HTTP client.
func (d *IdentityProviderDataSource) Configure(ctx context.Context, req datasource.ConfigureRequest, resp *datasource.ConfigureResponse) {
	if req.ProviderData == nil {
		return
	}
	httpClient, ok := req.ProviderData.(*client.HTTPClient)
	if !ok {
		resp.Diagnostics.AddError("Unexpected Data Source Configure Type", fmt.Sprintf("Expected *client.HTTPClient, got: %T", req.ProviderData))
		return
	}
	d.httpClient = httpClient
}

// Read reads the identity provider.
func (d *IdentityProviderDataSource) Read(ctx context.Context, req datasource.ReadRequest, resp *datasource.ReadResponse) {
	var config IdentityProviderDataSourceModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}

	realmName, alias := config.RealmID.ValueString(), config.Alias.ValueString()
	idp, err := client.NewIdentityProvidersClient(d.httpClient).GetIdentityProvider(ctx, realmName, alias)
	if err != nil {
		resp.Diagnostics.AddError("Error Reading Identity Provider", fmt.Sprintf("Unable to read identity provider %s in realm %s: %v", alias, realmName, err))
		return
	}

	m := IdentityProviderResourceModel{
		RealmID:       config.RealmID,
		DefaultScopes: types.StringNull(),
		Saml:          types.ObjectNull(samlAttrTypes),
	}
	resp.Diagnostics.Append(identityProviderToState(ctx, idp, &m)...)
	state := IdentityProviderDataSourceModel{
		ID: m.ID, RealmID: m.RealmID, Alias: m.Alias, DisplayName: m.DisplayName, Enabled: m.Enabled,
		ProviderType: m.ProviderType, ClientID: m.ClientID, AuthorizationURL: m.AuthorizationURL,
		TokenURL: m.TokenURL, UserinfoURL: m.UserinfoURL, JwksURL: m.JwksURL, Issuer: m.Issuer,
		DefaultScopes: m.DefaultScopes, TrustEmail: m.TrustEmail, LinkOnly: m.LinkOnly,
		SyncUserProfile: m.SyncUserProfile, Saml: m.Saml, SamlSP: m.SamlSP,
		CreatedAt: m.CreatedAt, UpdatedAt: m.UpdatedAt,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}
