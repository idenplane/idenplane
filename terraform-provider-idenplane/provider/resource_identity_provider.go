// Package provider implements the Terraform provider for Idenplane
package provider

import (
	"context"
	"regexp"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/int64default"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/objectplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"
	"github.com/hashicorp/terraform-plugin-framework/types/basetypes"
	"github.com/hashicorp/terraform-plugin-log/tflog"
	"github.com/idenplane/terraform-provider-idenplane/client"
)

var (
	_ resource.Resource                = &IdentityProviderResource{}
	_ resource.ResourceWithConfigure   = &IdentityProviderResource{}
	_ resource.ResourceWithImportState = &IdentityProviderResource{}
)

// Server-side defaults, repeated here so a plan shows the value that will be
// stored instead of "(known after apply)".
const (
	idpDefaultScopes     = "openid email profile"
	samlDefaultNameID    = "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent"
	samlDefaultBinding   = "redirect"
	samlDefaultUsername  = "email"
	samlDefaultClockSkew = 60
)

// IdentityProviderResource implements the identity provider resource
type IdentityProviderResource struct {
	baseResource
}

// IdentityProviderResourceModel is the Terraform model of an identity provider.
type IdentityProviderResourceModel struct {
	ID               types.String `tfsdk:"id"`
	RealmID          types.String `tfsdk:"realm_id"`
	Alias            types.String `tfsdk:"alias"`
	DisplayName      types.String `tfsdk:"display_name"`
	Enabled          types.Bool   `tfsdk:"enabled"`
	ProviderType     types.String `tfsdk:"provider_type"`
	ClientID         types.String `tfsdk:"client_id"`
	ClientSecret     types.String `tfsdk:"client_secret"`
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

// samlModel is the `saml` block.
type samlModel struct {
	EntityID             types.String `tfsdk:"entity_id"`
	SsoURL               types.String `tfsdk:"sso_url"`
	SsoBinding           types.String `tfsdk:"sso_binding"`
	SigningCertificates  types.List   `tfsdk:"signing_certificates"`
	NameIDFormat         types.String `tfsdk:"name_id_format"`
	SignAuthnRequests    types.Bool   `tfsdk:"sign_authn_requests"`
	WantAssertionsSigned types.Bool   `tfsdk:"want_assertions_signed"`
	WantResponseSigned   types.Bool   `tfsdk:"want_response_signed"`
	AllowSha1            types.Bool   `tfsdk:"allow_sha1"`
	SloURL               types.String `tfsdk:"slo_url"`
	ClockSkewSeconds     types.Int64  `tfsdk:"clock_skew_seconds"`
	SubjectAttribute     types.String `tfsdk:"subject_attribute"`
	UsernameSource       types.String `tfsdk:"username_source"`
	Attributes           types.Object `tfsdk:"attributes"`
}

type samlAttributesModel struct {
	Email     types.String `tfsdk:"email"`
	FirstName types.String `tfsdk:"first_name"`
	LastName  types.String `tfsdk:"last_name"`
	Username  types.String `tfsdk:"username"`
}

var samlAttributesAttrTypes = map[string]attr.Type{
	"email":      types.StringType,
	"first_name": types.StringType,
	"last_name":  types.StringType,
	"username":   types.StringType,
}

var samlAttrTypes = map[string]attr.Type{
	"entity_id":              types.StringType,
	"sso_url":                types.StringType,
	"sso_binding":            types.StringType,
	"signing_certificates":   types.ListType{ElemType: types.StringType},
	"name_id_format":         types.StringType,
	"sign_authn_requests":    types.BoolType,
	"want_assertions_signed": types.BoolType,
	"want_response_signed":   types.BoolType,
	"allow_sha1":             types.BoolType,
	"slo_url":                types.StringType,
	"clock_skew_seconds":     types.Int64Type,
	"subject_attribute":      types.StringType,
	"username_source":        types.StringType,
	"attributes":             types.ObjectType{AttrTypes: samlAttributesAttrTypes},
}

var samlSPAttrTypes = map[string]attr.Type{
	"entity_id":    types.StringType,
	"acs_url":      types.StringType,
	"metadata_url": types.StringType,
}

// NewIdentityProviderResource creates a new identity provider resource
func NewIdentityProviderResource() resource.Resource {
	return &IdentityProviderResource{}
}

// Metadata returns the resource metadata (name)
func (r *IdentityProviderResource) Metadata(ctx context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_identity_provider"
}

// Schema returns the resource schema
func (r *IdentityProviderResource) Schema(ctx context.Context, req resource.SchemaRequest, resp *resource.SchemaResponse) {
	optionalString := func(desc string) schema.StringAttribute {
		return schema.StringAttribute{MarkdownDescription: desc, Optional: true, Validators: []validator.String{stringvalidator.LengthAtLeast(1)}}
	}
	boolWithDefault := func(desc string, def bool) schema.BoolAttribute {
		return schema.BoolAttribute{MarkdownDescription: desc, Optional: true, Computed: true, Default: booldefault.StaticBool(def)}
	}

	resp.Schema = schema.Schema{
		MarkdownDescription: "Manages an external identity provider users of a realm can sign in with: " +
			"OpenID Connect (`oidc`), OAuth 2.0 (`oauth2`) or SAML 2.0 (`saml`).\n\n" +
			"For `oidc` and `oauth2`, set `client_id`, `client_secret`, `authorization_url` and `token_url`. " +
			"For `saml`, set the `saml` block instead.",

		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				MarkdownDescription: "The identity provider's ID.",
				Computed:            true,
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"realm_id": schema.StringAttribute{
				MarkdownDescription: "The name of the realm. Changing it replaces the identity provider.",
				Required:            true,
				PlanModifiers:       []planmodifier.String{stringplanmodifier.RequiresReplace()},
				Validators:          []validator.String{stringvalidator.LengthAtLeast(1)},
			},
			"alias": schema.StringAttribute{
				MarkdownDescription: "The identity provider's alias, used in its URLs: letters, digits, `.`, `_` and `-`. " +
					"Changing it replaces the identity provider.",
				Required:      true,
				PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace()},
				Validators: []validator.String{
					stringvalidator.RegexMatches(regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`), "must start with a letter or digit and contain only letters, digits, '.', '_' and '-'"),
				},
			},
			"display_name": optionalString("The name shown on the sign-in button."),
			"enabled":      boolWithDefault("Whether users can sign in with it. Defaults to `true`.", true),
			"provider_type": schema.StringAttribute{
				MarkdownDescription: "`oidc` (the default), `oauth2` or `saml`.",
				Optional:            true,
				Computed:            true,
				Default:             stringdefault.StaticString("oidc"),
				Validators:          []validator.String{stringvalidator.OneOf("oidc", "oauth2", "saml")},
			},
			"client_id": optionalString("The client ID Idenplane has at the provider (`oidc` and `oauth2`)."),
			"client_secret": schema.StringAttribute{
				MarkdownDescription: "The client secret Idenplane has at the provider (`oidc` and `oauth2`). " +
					"It is stored encrypted and never read back, so Terraform cannot detect a change made outside it.",
				Optional:  true,
				Sensitive: true,
			},
			"authorization_url": optionalString("The provider's authorization endpoint (`oidc` and `oauth2`)."),
			"token_url":         optionalString("The provider's token endpoint (`oidc` and `oauth2`)."),
			"userinfo_url":      optionalString("The provider's userinfo endpoint."),
			"jwks_url":          optionalString("The provider's JWKS URL, to verify ID token signatures (`oidc`)."),
			"issuer":            optionalString("The issuer the provider's ID tokens must carry (`oidc`)."),
			"default_scopes": schema.StringAttribute{
				MarkdownDescription: "The scopes requested, space-separated. Defaults to `openid email profile`.",
				Optional:            true,
				Computed:            true,
				Default:             stringdefault.StaticString(idpDefaultScopes),
			},
			"trust_email":       boolWithDefault("Treat the email the provider returns as verified. Defaults to `false`.", false),
			"link_only":         boolWithDefault("Only link to existing users; never create one. Defaults to `false`.", false),
			"sync_user_profile": boolWithDefault("Update the user's profile from the provider on each sign-in. Defaults to `true`.", true),
			"saml": schema.SingleNestedAttribute{
				MarkdownDescription: "SAML 2.0 settings, for `provider_type = \"saml\"`.",
				Optional:            true,
				Attributes: map[string]schema.Attribute{
					"entity_id": schema.StringAttribute{MarkdownDescription: "The identity provider's entity ID.", Required: true},
					"sso_url":   schema.StringAttribute{MarkdownDescription: "Where sign-in requests are sent.", Required: true},
					"sso_binding": schema.StringAttribute{
						MarkdownDescription: "`redirect` (the default) or `post`.",
						Optional:            true, Computed: true,
						Default:    stringdefault.StaticString(samlDefaultBinding),
						Validators: []validator.String{stringvalidator.OneOf("redirect", "post")},
					},
					"signing_certificates": schema.ListAttribute{
						MarkdownDescription: "The identity provider's signing certificates (PEM or base64), up to 5.",
						ElementType:         types.StringType,
						Required:            true,
						PlanModifiers:       []planmodifier.List{sameCertificatesAsState{}},
					},
					"name_id_format": schema.StringAttribute{
						MarkdownDescription: "The NameID format, as a URN. Defaults to persistent.",
						Optional:            true, Computed: true,
						Default: stringdefault.StaticString(samlDefaultNameID),
					},
					"sign_authn_requests":    boolWithDefault("Sign sign-in requests with the realm's key. Defaults to `false`.", false),
					"want_assertions_signed": boolWithDefault("Require a signed assertion. Defaults to `true`.", true),
					"want_response_signed":   boolWithDefault("Require a signed response. Defaults to `false`.", false),
					"allow_sha1":             boolWithDefault("Accept SHA-1 signatures. Defaults to `false`.", false),
					"slo_url":                optionalString("The identity provider's logout URL (stored only)."),
					"clock_skew_seconds": schema.Int64Attribute{
						MarkdownDescription: "Allowed clock difference, in seconds. Defaults to `60`.",
						Optional:            true, Computed: true,
						Default: int64default.StaticInt64(samlDefaultClockSkew),
					},
					"subject_attribute": optionalString("The attribute that identifies the user. Unset: the NameID does."),
					"username_source": schema.StringAttribute{
						MarkdownDescription: "Where the username comes from: `email` (the default), `nameId` or `attribute`.",
						Optional:            true, Computed: true,
						Default:    stringdefault.StaticString(samlDefaultUsername),
						Validators: []validator.String{stringvalidator.OneOf("email", "nameId", "attribute")},
					},
					"attributes": schema.SingleNestedAttribute{
						MarkdownDescription: "The names of the SAML attributes to read. Unset ones use common names.",
						Optional:            true,
						Attributes: map[string]schema.Attribute{
							"email":      optionalString("The email attribute."),
							"first_name": optionalString("The first name attribute."),
							"last_name":  optionalString("The last name attribute."),
							"username":   optionalString("The username attribute, for `username_source = \"attribute\"`."),
						},
					},
				},
			},
			"saml_sp": schema.SingleNestedAttribute{
				MarkdownDescription: "Idenplane's endpoints to enter at a SAML identity provider.",
				Computed:            true,
				PlanModifiers:       []planmodifier.Object{objectplanmodifier.UseStateForUnknown()},
				Attributes: map[string]schema.Attribute{
					"entity_id":    schema.StringAttribute{Computed: true, MarkdownDescription: "Idenplane's entity ID."},
					"acs_url":      schema.StringAttribute{Computed: true, MarkdownDescription: "The assertion consumer service URL."},
					"metadata_url": schema.StringAttribute{Computed: true, MarkdownDescription: "Idenplane's SP metadata URL."},
				},
			},
			"created_at": schema.StringAttribute{Computed: true, MarkdownDescription: "When it was created.", PlanModifiers: []planmodifier.String{stringplanmodifier.UseStateForUnknown()}},
			"updated_at": schema.StringAttribute{Computed: true, MarkdownDescription: "When it was last changed."},
		},
	}
}

// Create creates the identity provider
func (r *IdentityProviderResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan IdentityProviderResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	body := identityProviderRequest(ctx, plan, &resp.Diagnostics)
	if resp.Diagnostics.HasError() {
		return
	}
	body.Alias = plan.Alias.ValueString()

	realmName := plan.RealmID.ValueString()
	idp, err := client.NewIdentityProvidersClient(r.httpClient).CreateIdentityProvider(ctx, realmName, body)
	if err != nil {
		addAPIError(&resp.Diagnostics, "Error Creating Identity Provider", "Unable to create identity provider %s in realm %s: %v", plan.Alias.ValueString(), realmName, err)
		return
	}

	state := plan
	resp.Diagnostics.Append(identityProviderToState(ctx, idp, &state)...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
	tflog.Debug(ctx, "Identity provider created", map[string]interface{}{"alias": idp.Alias, "realm": realmName})
}

// Read refreshes the identity provider
func (r *IdentityProviderResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state IdentityProviderResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	realmName, alias := state.RealmID.ValueString(), state.Alias.ValueString()
	idp, err := client.NewIdentityProvidersClient(r.httpClient).GetIdentityProvider(ctx, realmName, alias)
	if err != nil {
		addAPIError(&resp.Diagnostics, "Error Reading Identity Provider", "Unable to read identity provider %s in realm %s: %v", alias, realmName, err)
		return
	}

	resp.Diagnostics.Append(identityProviderToState(ctx, idp, &state)...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

// Update changes the identity provider
func (r *IdentityProviderResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan IdentityProviderResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	body := identityProviderRequest(ctx, plan, &resp.Diagnostics)
	if resp.Diagnostics.HasError() {
		return
	}

	realmName, alias := plan.RealmID.ValueString(), plan.Alias.ValueString()
	idp, err := client.NewIdentityProvidersClient(r.httpClient).UpdateIdentityProvider(ctx, realmName, alias, body)
	if err != nil {
		addAPIError(&resp.Diagnostics, "Error Updating Identity Provider", "Unable to update identity provider %s in realm %s: %v", alias, realmName, err)
		return
	}

	state := plan
	resp.Diagnostics.Append(identityProviderToState(ctx, idp, &state)...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

// Delete deletes the identity provider
func (r *IdentityProviderResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state IdentityProviderResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	realmName, alias := state.RealmID.ValueString(), state.Alias.ValueString()
	if err := client.NewIdentityProvidersClient(r.httpClient).DeleteIdentityProvider(ctx, realmName, alias); err != nil {
		addAPIError(&resp.Diagnostics, "Error Deleting Identity Provider", "Unable to delete identity provider %s in realm %s: %v", alias, realmName, err)
	}
}

// ImportState imports an identity provider by "realm_id/alias". Its client
// secret cannot be read back: set client_secret in the configuration, and the
// next apply stores it again.
func (r *IdentityProviderResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	parts := strings.Split(req.ID, "/")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		resp.Diagnostics.AddError("Invalid Import ID", "Import ID must be in format: realm_id/alias")
		return
	}
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("realm_id"), parts[0])...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("alias"), parts[1])...)
}

// identityProviderRequest builds the create/update body from the plan.
func identityProviderRequest(ctx context.Context, plan IdentityProviderResourceModel, diags *diag.Diagnostics) client.IdentityProviderRequest {
	body := client.IdentityProviderRequest{
		DisplayName:     plan.DisplayName.ValueStringPointer(),
		Enabled:         plan.Enabled.ValueBoolPointer(),
		ProviderType:    plan.ProviderType.ValueString(),
		TrustEmail:      plan.TrustEmail.ValueBoolPointer(),
		LinkOnly:        plan.LinkOnly.ValueBoolPointer(),
		SyncUserProfile: plan.SyncUserProfile.ValueBoolPointer(),
	}

	if plan.ProviderType.ValueString() != "saml" {
		if !plan.Saml.IsNull() {
			diags.AddAttributeError(path.Root("saml"), "Invalid Configuration", "The saml block applies to provider_type \"saml\" only.")
			return body
		}
		body.ClientID = plan.ClientID.ValueStringPointer()
		body.ClientSecret = plan.ClientSecret.ValueStringPointer()
		body.AuthorizationURL = plan.AuthorizationURL.ValueStringPointer()
		body.TokenURL = plan.TokenURL.ValueStringPointer()
		body.UserinfoURL = plan.UserinfoURL.ValueStringPointer()
		body.JwksURL = plan.JwksURL.ValueStringPointer()
		body.Issuer = plan.Issuer.ValueStringPointer()
		body.DefaultScopes = plan.DefaultScopes.ValueStringPointer()
		return body
	}

	for _, a := range []struct {
		name string
		v    types.String
	}{{"client_id", plan.ClientID}, {"client_secret", plan.ClientSecret}, {"authorization_url", plan.AuthorizationURL}, {"token_url", plan.TokenURL}} {
		if !a.v.IsNull() {
			diags.AddAttributeError(path.Root(a.name), "Invalid Configuration", a.name+" does not apply to provider_type \"saml\".")
		}
	}
	if plan.Saml.IsNull() || plan.Saml.IsUnknown() {
		diags.AddAttributeError(path.Root("saml"), "Missing SAML Settings", "provider_type \"saml\" needs the saml block.")
		return body
	}
	var s samlModel
	diags.Append(plan.Saml.As(ctx, &s, basetypes.ObjectAsOptions{})...)
	var certs []string
	diags.Append(s.SigningCertificates.ElementsAs(ctx, &certs, false)...)
	cfg := &client.SamlConfig{
		EntityID:             s.EntityID.ValueString(),
		SsoURL:               s.SsoURL.ValueString(),
		SsoBinding:           s.SsoBinding.ValueString(),
		SigningCertificates:  certs,
		NameIDFormat:         s.NameIDFormat.ValueString(),
		SignAuthnRequests:    s.SignAuthnRequests.ValueBoolPointer(),
		WantAssertionsSigned: s.WantAssertionsSigned.ValueBoolPointer(),
		WantResponseSigned:   s.WantResponseSigned.ValueBoolPointer(),
		AllowSha1:            s.AllowSha1.ValueBoolPointer(),
		SloURL:               s.SloURL.ValueStringPointer(),
		ClockSkewSeconds:     s.ClockSkewSeconds.ValueInt64Pointer(),
		SubjectAttribute:     s.SubjectAttribute.ValueStringPointer(),
		UsernameSource:       s.UsernameSource.ValueString(),
	}
	if !s.Attributes.IsNull() && !s.Attributes.IsUnknown() {
		var a samlAttributesModel
		diags.Append(s.Attributes.As(ctx, &a, basetypes.ObjectAsOptions{})...)
		cfg.Attributes = &client.SamlAttributes{
			Email:     a.Email.ValueStringPointer(),
			FirstName: a.FirstName.ValueStringPointer(),
			LastName:  a.LastName.ValueStringPointer(),
			Username:  a.Username.ValueStringPointer(),
		}
	}
	body.SamlConfig = cfg
	return body
}

// identityProviderToState copies the API's view into state. The client secret
// comes back as a placeholder, so state keeps the configured value; signing
// certificates come back re-wrapped as PEM, so state keeps the configured
// spelling while it names the same certificates.
func identityProviderToState(ctx context.Context, idp *client.IdentityProvider, state *IdentityProviderResourceModel) diag.Diagnostics {
	var diags diag.Diagnostics
	state.ID = types.StringValue(idp.ID)
	state.Alias = types.StringValue(idp.Alias)
	state.DisplayName = nullableString(idp.DisplayName)
	state.Enabled = types.BoolValue(idp.Enabled)
	state.ProviderType = types.StringValue(idp.ProviderType)
	state.TrustEmail = types.BoolValue(idp.TrustEmail)
	state.LinkOnly = types.BoolValue(idp.LinkOnly)
	state.SyncUserProfile = types.BoolValue(idp.SyncUserProfile)
	state.CreatedAt = types.StringValue(idp.CreatedAt)
	state.UpdatedAt = types.StringValue(idp.UpdatedAt)

	if idp.ProviderType == "saml" {
		state.ClientID = types.StringNull()
		state.ClientSecret = types.StringNull()
		state.AuthorizationURL = types.StringNull()
		state.TokenURL = types.StringNull()
		state.UserinfoURL = types.StringNull()
		state.JwksURL = types.StringNull()
		state.Issuer = types.StringNull()
		// Not used by SAML; keep the configured value (or the default).
		if state.DefaultScopes.IsNull() || state.DefaultScopes.IsUnknown() {
			state.DefaultScopes = types.StringValue(idpDefaultScopes)
		}
	} else {
		state.ClientID = types.StringValue(idp.ClientID)
		state.AuthorizationURL = types.StringValue(idp.AuthorizationURL)
		state.TokenURL = types.StringValue(idp.TokenURL)
		state.UserinfoURL = nullableString(idp.UserinfoURL)
		state.JwksURL = nullableString(idp.JwksURL)
		state.Issuer = nullableString(idp.Issuer)
		state.DefaultScopes = types.StringValue(idp.DefaultScopes)
		if state.ClientSecret.IsUnknown() {
			state.ClientSecret = types.StringNull()
		}
	}

	if idp.SamlConfig == nil {
		state.Saml = types.ObjectNull(samlAttrTypes)
	} else {
		obj, d := samlToObject(ctx, idp.SamlConfig, state.Saml)
		diags.Append(d...)
		state.Saml = obj
	}

	if idp.SamlSP == nil {
		state.SamlSP = types.ObjectNull(samlSPAttrTypes)
	} else {
		obj, d := types.ObjectValue(samlSPAttrTypes, map[string]attr.Value{
			"entity_id":    types.StringValue(idp.SamlSP.EntityID),
			"acs_url":      types.StringValue(idp.SamlSP.AcsURL),
			"metadata_url": types.StringValue(idp.SamlSP.MetadataURL),
		})
		diags.Append(d...)
		state.SamlSP = obj
	}
	return diags
}

func samlToObject(ctx context.Context, cfg *client.SamlConfig, prior types.Object) (types.Object, diag.Diagnostics) {
	var diags diag.Diagnostics

	certs := cfg.SigningCertificates
	var priorModel samlModel
	priorHasAttributes := false
	if !prior.IsNull() && !prior.IsUnknown() {
		diags.Append(prior.As(ctx, &priorModel, basetypes.ObjectAsOptions{})...)
		var priorCerts []string
		diags.Append(priorModel.SigningCertificates.ElementsAs(ctx, &priorCerts, false)...)
		if sameCertificates(priorCerts, certs) {
			certs = priorCerts
		}
		priorHasAttributes = !priorModel.Attributes.IsNull()
	}
	certList, d := types.ListValueFrom(ctx, types.StringType, certs)
	diags.Append(d...)

	attributes := types.ObjectNull(samlAttributesAttrTypes)
	if a := cfg.Attributes; a != nil && (priorHasAttributes || a.Email != nil || a.FirstName != nil || a.LastName != nil || a.Username != nil) {
		attributes, d = types.ObjectValue(samlAttributesAttrTypes, map[string]attr.Value{
			"email":      nullableString(a.Email),
			"first_name": nullableString(a.FirstName),
			"last_name":  nullableString(a.LastName),
			"username":   nullableString(a.Username),
		})
		diags.Append(d...)
	}

	obj, d := types.ObjectValue(samlAttrTypes, map[string]attr.Value{
		"entity_id":              types.StringValue(cfg.EntityID),
		"sso_url":                types.StringValue(cfg.SsoURL),
		"sso_binding":            types.StringValue(cfg.SsoBinding),
		"signing_certificates":   certList,
		"name_id_format":         types.StringValue(cfg.NameIDFormat),
		"sign_authn_requests":    types.BoolPointerValue(cfg.SignAuthnRequests),
		"want_assertions_signed": types.BoolPointerValue(cfg.WantAssertionsSigned),
		"want_response_signed":   types.BoolPointerValue(cfg.WantResponseSigned),
		"allow_sha1":             types.BoolPointerValue(cfg.AllowSha1),
		"slo_url":                nullableString(cfg.SloURL),
		"clock_skew_seconds":     types.Int64PointerValue(cfg.ClockSkewSeconds),
		"subject_attribute":      nullableString(cfg.SubjectAttribute),
		"username_source":        types.StringValue(cfg.UsernameSource),
		"attributes":             attributes,
	})
	diags.Append(d...)
	return obj, diags
}

// sameCertificates reports whether two certificate lists hold the same
// certificates in the same order, ignoring PEM armor and line breaks.
func sameCertificates(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if certificateBody(a[i]) != certificateBody(b[i]) {
			return false
		}
	}
	return true
}

func certificateBody(s string) string {
	s = strings.ReplaceAll(s, "-----BEGIN CERTIFICATE-----", "")
	s = strings.ReplaceAll(s, "-----END CERTIFICATE-----", "")
	return strings.Join(strings.Fields(s), "")
}

// nullableString maps a missing or empty API string to null.
func nullableString(s *string) types.String {
	if s == nil || *s == "" {
		return types.StringNull()
	}
	return types.StringValue(*s)
}

// sameCertificatesAsState keeps the state's spelling of the signing
// certificates when the configuration names the same ones (after an import,
// state holds the server's PEM and the configuration the file's).
type sameCertificatesAsState struct{}

func (sameCertificatesAsState) Description(context.Context) string {
	return "Ignores PEM armor and line-break differences in signing certificates."
}

func (m sameCertificatesAsState) MarkdownDescription(ctx context.Context) string {
	return m.Description(ctx)
}

func (sameCertificatesAsState) PlanModifyList(ctx context.Context, req planmodifier.ListRequest, resp *planmodifier.ListResponse) {
	if req.StateValue.IsNull() || req.PlanValue.IsNull() || req.PlanValue.IsUnknown() {
		return
	}
	var planned, stored []string
	if req.PlanValue.ElementsAs(ctx, &planned, false).HasError() || req.StateValue.ElementsAs(ctx, &stored, false).HasError() {
		return
	}
	if sameCertificates(planned, stored) {
		resp.PlanValue = req.StateValue
	}
}
