// Package provider implements the Terraform provider for Idenplane
package provider

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/boolplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/listplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/setplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"
	"github.com/hashicorp/terraform-plugin-log/tflog"
	"github.com/idenplane/terraform-provider-idenplane/client"
)

// Ensure the implementation satisfies the expected interfaces
var (
	_ resource.Resource                = &ClientResource{}
	_ resource.ResourceWithConfigure   = &ClientResource{}
	_ resource.ResourceWithImportState = &ClientResource{}
)

// ClientResource implements the client resource
type ClientResource struct {
	baseResource
}

// ClientResourceModel represents the Terraform model for client resource
type ClientResourceModel struct {
	ID                               types.String `tfsdk:"id"`
	RealmID                          types.String `tfsdk:"realm_id"`
	ClientID                         types.String `tfsdk:"client_id"`
	ClientType                       types.String `tfsdk:"client_type"`
	Name                             types.String `tfsdk:"name"`
	Description                      types.String `tfsdk:"description"`
	Enabled                          types.Bool   `tfsdk:"enabled"`
	RedirectUris                     types.List   `tfsdk:"redirect_uris"`
	WebOrigins                       types.List   `tfsdk:"web_origins"`
	GrantTypes                       types.List   `tfsdk:"grant_types"`
	RequireConsent                   types.Bool   `tfsdk:"require_consent"`
	BackchannelLogoutUri             types.String `tfsdk:"backchannel_logout_uri"`
	BackchannelLogoutSessionRequired types.Bool   `tfsdk:"backchannel_logout_session_required"`
	ServiceAccountUserID             types.String `tfsdk:"service_account_user_id"`
	BaseURL                          types.String `tfsdk:"base_url"`
	ResourceIdentifier               types.String `tfsdk:"resource_identifier"`
	APIScopes                        types.Set    `tfsdk:"api_scopes"`
	RequireAPIScope                  types.Bool   `tfsdk:"require_api_scope"`
	PolicyEnforcementMode            types.String `tfsdk:"policy_enforcement_mode"`
	TokenExchangeAudiences           types.List   `tfsdk:"token_exchange_audiences"`
	JwksURI                          types.String `tfsdk:"jwks_uri"`
	Jwks                             types.String `tfsdk:"jwks"`
	ClientSecret                     types.String `tfsdk:"client_secret"`
	CreatedAt                        types.String `tfsdk:"created_at"`
	UpdatedAt                        types.String `tfsdk:"updated_at"`
}

// NewClientResource creates a new client resource
func NewClientResource() resource.Resource {
	return &ClientResource{}
}

// Metadata returns the resource metadata (name)
func (r *ClientResource) Metadata(ctx context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_client"
}

// Schema returns the resource schema
func (r *ClientResource) Schema(ctx context.Context, req resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "Manages an Idenplane OAuth client. This resource allows you to create, update, and delete OAuth clients.",

		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				MarkdownDescription: "Unique identifier for the client (UUID, computed)",
				Computed:            true,
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"realm_id": schema.StringAttribute{
				MarkdownDescription: "The realm ID this client belongs to",
				Required:            true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
				Validators: []validator.String{
					stringvalidator.LengthAtLeast(1),
				},
			},
			"client_id": schema.StringAttribute{
				MarkdownDescription: "The OAuth client identifier (client_id)",
				Required:            true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
				Validators: []validator.String{
					stringvalidator.LengthAtLeast(1),
				},
			},
			"client_type": schema.StringAttribute{
				MarkdownDescription: "`confidential` (the default) or `public`, in either case.",
				Validators:          []validator.String{stringvalidator.OneOfCaseInsensitive("confidential", "public")},
				Optional:            true,
				Computed:            true,
			},
			"name": schema.StringAttribute{
				MarkdownDescription: "Display name of the client",
				Optional:            true,
				Computed:            true,
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"description": schema.StringAttribute{
				MarkdownDescription: "Description of the client",
				Optional:            true,
				Computed:            true,
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"enabled": schema.BoolAttribute{
				MarkdownDescription: "Whether the client is enabled",
				Optional:            true,
				Computed:            true,
			},
			"redirect_uris": schema.ListAttribute{
				MarkdownDescription: "List of valid redirect URIs",
				Optional:            true,
				Computed:            true,
				PlanModifiers:       []planmodifier.List{listplanmodifier.UseStateForUnknown()},
				ElementType:         types.StringType,
			},
			"web_origins": schema.ListAttribute{
				MarkdownDescription: "List of allowed web origins for CORS",
				Optional:            true,
				Computed:            true,
				PlanModifiers:       []planmodifier.List{listplanmodifier.UseStateForUnknown()},
				ElementType:         types.StringType,
			},
			"grant_types": schema.ListAttribute{
				MarkdownDescription: "List of allowed grant types",
				Optional:            true,
				Computed:            true,
				PlanModifiers:       []planmodifier.List{listplanmodifier.UseStateForUnknown()},
				ElementType:         types.StringType,
			},
			"require_consent": schema.BoolAttribute{
				MarkdownDescription: "Whether consent is required from users",
				Optional:            true,
				Computed:            true,
			},
			"backchannel_logout_uri": schema.StringAttribute{
				MarkdownDescription: "Backchannel logout URI",
				Optional:            true,
				Computed:            true,
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"backchannel_logout_session_required": schema.BoolAttribute{
				MarkdownDescription: "Whether backchannel logout session is required",
				Optional:            true,
				Computed:            true,
			},
			"service_account_user_id": schema.StringAttribute{
				MarkdownDescription: "Service account user ID (computed if client is a service account)",
				Computed:            true,
			},
			"base_url": schema.StringAttribute{
				MarkdownDescription: "The application's home page (Keycloak's *Home URL*): an absolute http(s) URL. The account console's *My applications* page links to it. An empty string removes it.",
				Optional:            true,
				Computed:            true,
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"resource_identifier": schema.StringAttribute{
				MarkdownDescription: "Makes the client a resource server: its RFC 8707 resource identifier (an absolute URI without a fragment, unique in the realm). An empty string removes it.",
				Optional:            true,
				Computed:            true,
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"api_scopes": schema.SetAttribute{
				MarkdownDescription: "Names of the realm's client scopes accepted by this API. Requires a resource identifier. Assign permissions to callers separately.",
				Optional:            true,
				Computed:            true,
				PlanModifiers:       []planmodifier.Set{setplanmodifier.UseStateForUnknown()},
				ElementType:         types.StringType,
			},
			"require_api_scope": schema.BoolAttribute{
				MarkdownDescription: "Require at least one granted API scope for tokens targeting this resource server. Defaults to false. Requires a nonempty api_scopes set.",
				Optional:            true,
				Computed:            true,
				PlanModifiers:       []planmodifier.Bool{boolplanmodifier.UseStateForUnknown()},
			},
			"policy_enforcement_mode": schema.StringAttribute{
				MarkdownDescription: "Whether the realm's authorization policies decide if the client gets tokens: `DISABLED` (the default), `PERMISSIVE` or `ENFORCING`.",
				Optional:            true,
				Computed:            true,
				Validators:          []validator.String{stringvalidator.OneOf("DISABLED", "PERMISSIVE", "ENFORCING")},
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"token_exchange_audiences": schema.ListAttribute{
				MarkdownDescription: "Token exchange (RFC 8693): the client_ids this client may exchange a token for a token to. It also needs the token-exchange grant type and must be confidential. An empty list removes them all.",
				Optional:            true,
				Computed:            true,
				PlanModifiers:       []planmodifier.List{listplanmodifier.UseStateForUnknown()},
				ElementType:         types.StringType,
			},
			"jwks_uri": schema.StringAttribute{
				MarkdownDescription: "`private_key_jwt`: the URL the client publishes its JWK Set at (https). Use either this or `jwks`. An empty string removes it.",
				Optional:            true,
				Computed:            true,
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"jwks": schema.StringAttribute{
				MarkdownDescription: "`private_key_jwt`: the client's public signing keys as a JWK Set, as JSON (for example `jsonencode({ keys = [...] })`). Use either this or `jwks_uri`. An empty string removes it.",
				Optional:            true,
				Computed:            true,
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"client_secret": schema.StringAttribute{
				MarkdownDescription: "Client secret (sensitive, computed on creation for confidential clients)",
				Computed:            true,
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
				Sensitive:           true,
			},
			"created_at": schema.StringAttribute{
				MarkdownDescription: "Creation timestamp (computed)",
				Computed:            true,
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"updated_at": schema.StringAttribute{
				MarkdownDescription: "Last update timestamp (computed)",
				Computed:            true,
			},
		},
	}
}

// Create creates the client resource
func (r *ClientResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	tflog.Debug(ctx, "Creating client resource")

	// Get the plan from the config
	var plan ClientResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	// Build the create request
	createReq := client.CreateClientRequest{
		ClientID: plan.ClientID.ValueString(),
	}

	// Map optional fields from the plan
	resp.Diagnostics.Append(mapClientPlanToCreateRequest(ctx, plan, &createReq)...)
	if resp.Diagnostics.HasError() {
		return
	}

	// Create the clients client and call the API
	clientsClient := client.NewClientsClient(r.httpClient)
	realmName := plan.RealmID.ValueString()

	clientData, err := clientsClient.CreateClient(ctx, realmName, createReq)
	if err != nil {
		addAPIError(&resp.Diagnostics, "Error Creating Client", "Unable to create client %s in realm %s: %v", plan.ClientID.ValueString(), realmName, err)
		return
	}

	// Map the response to the Terraform state
	state := plan
	mapClientToState(ctx, clientData, &state)

	// Set the state
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	tflog.Debug(ctx, "Client created successfully", map[string]interface{}{
		"client_id": clientData.ClientID,
		"id":        clientData.ID,
		"realm_id":  realmName,
	})
}

// Read reads the client resource
func (r *ClientResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	tflog.Debug(ctx, "Reading client resource")

	// Get the current state
	var state ClientResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	clientID := state.ClientID.ValueString()
	realmName := state.RealmID.ValueString()

	if clientID == "" || realmName == "" {
		resp.Diagnostics.AddError(
			"Invalid State",
			"Client ID and Realm ID are required in state",
		)
		return
	}

	// Create the clients client and fetch the client
	clientsClient := client.NewClientsClient(r.httpClient)

	clientData, err := clientsClient.GetClient(ctx, realmName, clientID)
	if err != nil {
		// Check if the client was deleted
		addAPIError(&resp.Diagnostics, "Error Reading Client", "Unable to read client %s in realm %s: %v", clientID, realmName, err)
		return
	}

	// Map the response to the Terraform state
	mapClientToState(ctx, clientData, &state)

	// Set the state
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	tflog.Debug(ctx, "Client read successfully", map[string]interface{}{
		"client_id": clientData.ClientID,
		"id":        clientData.ID,
	})
}

// Update updates the client resource
func (r *ClientResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	tflog.Debug(ctx, "Updating client resource")

	// Get the plan from the config
	var plan ClientResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	// Get the current state to get the realm name and client ID
	var state ClientResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	clientID := state.ClientID.ValueString()
	realmName := state.RealmID.ValueString()

	// Build the update request
	updateReq := client.UpdateClientRequest{}

	// Map optional fields from the plan
	resp.Diagnostics.Append(mapClientPlanToUpdateRequest(ctx, plan, &updateReq)...)
	if resp.Diagnostics.HasError() {
		return
	}

	// Create the clients client and call the API
	clientsClient := client.NewClientsClient(r.httpClient)

	clientData, err := clientsClient.UpdateClient(ctx, realmName, clientID, updateReq)
	if err != nil {
		addAPIError(&resp.Diagnostics, "Error Updating Client", "Unable to update client %s in realm %s: %v", clientID, realmName, err)
		return
	}

	// Map the response to the Terraform state
	// The API returns the secret only when it is issued: keep the stored one.
	newState := plan
	mapClientToState(ctx, clientData, &newState)

	// Ensure realm_id and client_id are preserved from the original state
	newState.RealmID = state.RealmID
	newState.ClientID = state.ClientID

	// Set the state
	resp.Diagnostics.Append(resp.State.Set(ctx, &newState)...)
	if resp.Diagnostics.HasError() {
		return
	}

	tflog.Debug(ctx, "Client updated successfully", map[string]interface{}{
		"client_id": clientData.ClientID,
		"id":        clientData.ID,
	})
}

// Delete deletes the client resource
func (r *ClientResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	tflog.Debug(ctx, "Deleting client resource")

	// Get the current state
	var state ClientResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	clientID := state.ClientID.ValueString()
	realmName := state.RealmID.ValueString()

	if clientID == "" || realmName == "" {
		resp.Diagnostics.AddError(
			"Invalid State",
			"Client ID and Realm ID are required in state",
		)
		return
	}

	// Create the clients client and delete the client
	clientsClient := client.NewClientsClient(r.httpClient)

	err := clientsClient.DeleteClient(ctx, realmName, clientID)
	if err != nil {
		addAPIError(&resp.Diagnostics, "Error Deleting Client", "Unable to delete client %s in realm %s: %v", clientID, realmName, err)
		return
	}

	tflog.Debug(ctx, "Client deleted successfully", map[string]interface{}{
		"client_id": clientID,
		"realm_id":  realmName,
	})
}

// ImportState imports the client resource state
func (r *ClientResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	// The import ID format is: realm_id/client_id
	importID := req.ID
	if importID == "" {
		resp.Diagnostics.AddError(
			"Invalid Import ID",
			"Import ID must be in format: realm_id/client_id",
		)
		return
	}

	// Parse the import ID
	parts := strings.Split(importID, "/")
	if len(parts) != 2 {
		resp.Diagnostics.AddError(
			"Invalid Import ID",
			"Import ID must be in format: realm_id/client_id",
		)
		return
	}

	realmName := parts[0]
	clientID := parts[1]

	if realmName == "" || clientID == "" {
		resp.Diagnostics.AddError(
			"Invalid Import ID",
			"Both realm_id and client_id must be provided in format: realm_id/client_id",
		)
		return
	}

	// Fetch the client to ensure it exists and get its data
	clientsClient := client.NewClientsClient(r.httpClient)

	clientData, err := clientsClient.GetClient(ctx, realmName, clientID)
	if err != nil {
		addAPIError(&resp.Diagnostics, "Error Importing Client", "Unable to import client %s in realm %s: %v", clientID, realmName, err)
		return
	}

	// Map the client to the state
	var state ClientResourceModel
	mapClientToState(ctx, clientData, &state)
	state.RealmID = types.StringValue(realmName)

	// Set the state with the import ID
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	tflog.Debug(ctx, "Client imported successfully", map[string]interface{}{
		"client_id": clientData.ClientID,
		"id":        clientData.ID,
		"realm_id":  realmName,
	})
}

// mapClientPlanToCreateRequest maps the Terraform plan to the create request,
// returning diagnostics from any list-to-slice conversion that failed.
func mapClientPlanToCreateRequest(ctx context.Context, plan ClientResourceModel, req *client.CreateClientRequest) diag.Diagnostics {
	var diags diag.Diagnostics

	if !plan.ClientType.IsNull() && !plan.ClientType.IsUnknown() {
		req.ClientType = strings.ToUpper(plan.ClientType.ValueString())
	}

	if !plan.Name.IsNull() && !plan.Name.IsUnknown() {
		req.Name = plan.Name.ValueString()
	}

	if !plan.Description.IsNull() && !plan.Description.IsUnknown() {
		req.Description = plan.Description.ValueString()
	}

	if !plan.Enabled.IsNull() && !plan.Enabled.IsUnknown() {
		enabled := plan.Enabled.ValueBool()
		req.Enabled = &enabled
	}

	if !plan.RedirectUris.IsNull() && !plan.RedirectUris.IsUnknown() {
		var uris []string
		diags.Append(plan.RedirectUris.ElementsAs(ctx, &uris, false)...)
		req.RedirectUris = uris
	}

	if !plan.WebOrigins.IsNull() && !plan.WebOrigins.IsUnknown() {
		var origins []string
		diags.Append(plan.WebOrigins.ElementsAs(ctx, &origins, false)...)
		req.WebOrigins = origins
	}

	if !plan.GrantTypes.IsNull() && !plan.GrantTypes.IsUnknown() {
		var grantTypes []string
		diags.Append(plan.GrantTypes.ElementsAs(ctx, &grantTypes, false)...)
		req.GrantTypes = grantTypes
	}

	if !plan.RequireConsent.IsNull() && !plan.RequireConsent.IsUnknown() {
		val := plan.RequireConsent.ValueBool()
		req.RequireConsent = &val
	}

	if !plan.BackchannelLogoutUri.IsNull() && !plan.BackchannelLogoutUri.IsUnknown() {
		req.BackchannelLogoutUri = plan.BackchannelLogoutUri.ValueString()
	}

	if !plan.BackchannelLogoutSessionRequired.IsNull() && !plan.BackchannelLogoutSessionRequired.IsUnknown() {
		val := plan.BackchannelLogoutSessionRequired.ValueBool()
		req.BackchannelLogoutSessionRequired = &val
	}

	diags.Append(mapClientSettingsSince019(ctx, plan, &req.ClientSettingsSince019)...)
	return diags
}

// mapClientPlanToUpdateRequest maps the Terraform plan to the update request,
// returning diagnostics from any list-to-slice conversion that failed.
func mapClientPlanToUpdateRequest(ctx context.Context, plan ClientResourceModel, req *client.UpdateClientRequest) diag.Diagnostics {
	var diags diag.Diagnostics

	if !plan.ClientType.IsNull() && !plan.ClientType.IsUnknown() {
		req.ClientType = strings.ToUpper(plan.ClientType.ValueString())
	}

	if !plan.Name.IsNull() && !plan.Name.IsUnknown() {
		req.Name = plan.Name.ValueString()
	}

	if !plan.Description.IsNull() && !plan.Description.IsUnknown() {
		req.Description = plan.Description.ValueString()
	}

	if !plan.Enabled.IsNull() && !plan.Enabled.IsUnknown() {
		enabled := plan.Enabled.ValueBool()
		req.Enabled = &enabled
	}

	if !plan.RedirectUris.IsNull() && !plan.RedirectUris.IsUnknown() {
		var uris []string
		diags.Append(plan.RedirectUris.ElementsAs(ctx, &uris, false)...)
		req.RedirectUris = uris
	}

	if !plan.WebOrigins.IsNull() && !plan.WebOrigins.IsUnknown() {
		var origins []string
		diags.Append(plan.WebOrigins.ElementsAs(ctx, &origins, false)...)
		req.WebOrigins = origins
	}

	if !plan.GrantTypes.IsNull() && !plan.GrantTypes.IsUnknown() {
		var grantTypes []string
		diags.Append(plan.GrantTypes.ElementsAs(ctx, &grantTypes, false)...)
		req.GrantTypes = grantTypes
	}

	if !plan.RequireConsent.IsNull() && !plan.RequireConsent.IsUnknown() {
		val := plan.RequireConsent.ValueBool()
		req.RequireConsent = &val
	}

	if !plan.BackchannelLogoutUri.IsNull() && !plan.BackchannelLogoutUri.IsUnknown() {
		req.BackchannelLogoutUri = plan.BackchannelLogoutUri.ValueString()
	}

	if !plan.BackchannelLogoutSessionRequired.IsNull() && !plan.BackchannelLogoutSessionRequired.IsUnknown() {
		val := plan.BackchannelLogoutSessionRequired.ValueBool()
		req.BackchannelLogoutSessionRequired = &val
	}

	diags.Append(mapClientSettingsSince019(ctx, plan, &req.ClientSettingsSince019)...)
	return diags
}

// configured reports whether a planned value was set in the configuration.
func configured(v interface {
	IsNull() bool
	IsUnknown() bool
}) bool {
	return !v.IsNull() && !v.IsUnknown()
}

// mapClientSettingsSince019 maps the settings added in 0.19 and later from
// the plan. Only configured ones are sent; an empty string (or list) removes
// the setting.
func mapClientSettingsSince019(ctx context.Context, plan ClientResourceModel, out *client.ClientSettingsSince019) diag.Diagnostics {
	var diags diag.Diagnostics

	if configured(plan.BaseURL) {
		v := plan.BaseURL.ValueString()
		out.BaseURL = &v
	}
	if configured(plan.ResourceIdentifier) {
		v := plan.ResourceIdentifier.ValueString()
		out.ResourceIdentifier = &v
	}
	if configured(plan.APIScopes) {
		scopes := []string{}
		diags.Append(plan.APIScopes.ElementsAs(ctx, &scopes, false)...)
		out.APIScopes = &scopes
	}
	if configured(plan.RequireAPIScope) {
		v := plan.RequireAPIScope.ValueBool()
		out.RequireAPIScope = &v
	}
	if configured(plan.PolicyEnforcementMode) {
		out.PolicyEnforcementMode = plan.PolicyEnforcementMode.ValueString()
	}
	if configured(plan.TokenExchangeAudiences) {
		audiences := []string{}
		diags.Append(plan.TokenExchangeAudiences.ElementsAs(ctx, &audiences, false)...)
		out.TokenExchangeAudiences = &audiences
	}
	if configured(plan.JwksURI) {
		if v := plan.JwksURI.ValueString(); v == "" {
			out.JwksURI = client.NullJSON
		} else {
			raw, _ := json.Marshal(v)
			out.JwksURI = raw
		}
	}
	if configured(plan.Jwks) {
		if v := plan.Jwks.ValueString(); v == "" {
			out.Jwks = client.NullJSON
		} else if !json.Valid([]byte(v)) {
			diags.AddAttributeError(path.Root("jwks"), "Invalid JWK Set", "jwks must be JSON, for example jsonencode({ keys = [...] }).")
		} else {
			out.Jwks = json.RawMessage(v)
		}
	}
	return diags
}

// sameJSON reports whether two JSON documents hold the same value, whatever
// their key order and spacing.
func sameJSON(a, b string) bool {
	var va, vb interface{}
	if json.Unmarshal([]byte(a), &va) != nil || json.Unmarshal([]byte(b), &vb) != nil {
		return false
	}
	return reflect.DeepEqual(va, vb)
}

// mapClientSettingsSince019ToState maps the settings added in 0.19 and later
// from the API to the state. An unset string reads as "", so a configured ""
// (remove) stays consistent.
func mapClientSettingsSince019ToState(ctx context.Context, clientData *client.Client, state *ClientResourceModel) {
	str := func(v *string) types.String {
		if v == nil {
			return types.StringValue("")
		}
		return types.StringValue(*v)
	}
	state.BaseURL = str(clientData.BaseURL)
	state.ResourceIdentifier = str(clientData.ResourceIdentifier)
	state.RequireAPIScope = types.BoolValue(clientData.RequireAPIScope)
	scopes := clientData.APIScopes
	if scopes == nil {
		scopes = []string{}
	}
	if set, d := types.SetValueFrom(ctx, types.StringType, scopes); !d.HasError() {
		state.APIScopes = set
	}
	state.JwksURI = str(clientData.JwksURI)
	mode := clientData.PolicyEnforcementMode
	if mode == "" {
		mode = "DISABLED"
	}
	state.PolicyEnforcementMode = types.StringValue(mode)

	audiences := clientData.TokenExchangeAudiences
	if audiences == nil {
		audiences = []string{}
	}
	if list, d := types.ListValueFrom(ctx, types.StringType, audiences); !d.HasError() {
		state.TokenExchangeAudiences = list
	}

	// The server may return the JWK Set with its keys in another order:
	// keep the configured text when it holds the same value.
	jwks := ""
	if len(clientData.Jwks) > 0 && string(clientData.Jwks) != "null" {
		jwks = string(clientData.Jwks)
	}
	if !(configured(state.Jwks) && sameJSON(state.Jwks.ValueString(), jwks)) {
		state.Jwks = types.StringValue(jwks)
	}
}

// mapClientToState maps the API client response to the Terraform state
func mapClientToState(ctx context.Context, clientData *client.Client, state *ClientResourceModel) {
	state.ID = types.StringValue(clientData.ID)
	// realm_id holds the realm name, as configured; the API answers the realm UUID.
	state.ClientID = types.StringValue(clientData.ClientID)
	// The API answers CONFIDENTIAL or PUBLIC; keep the configured spelling.
	if !strings.EqualFold(state.ClientType.ValueString(), clientData.ClientType) {
		state.ClientType = types.StringValue(strings.ToLower(clientData.ClientType))
	}
	state.Name = types.StringValue(clientData.Name)
	state.Description = types.StringValue(clientData.Description)
	state.Enabled = types.BoolValue(clientData.Enabled)
	state.RequireConsent = types.BoolValue(clientData.RequireConsent)
	state.BackchannelLogoutUri = types.StringValue(clientData.BackchannelLogoutUri)
	state.BackchannelLogoutSessionRequired = types.BoolValue(clientData.BackchannelLogoutSessionRequired)
	state.ServiceAccountUserID = types.StringValue(clientData.ServiceAccountUserID)
	state.CreatedAt = types.StringValue(clientData.CreatedAt)
	state.UpdatedAt = types.StringValue(clientData.UpdatedAt)
	mapClientSettingsSince019ToState(ctx, clientData, state)

	// Include client secret if returned (only on creation for confidential clients)
	if clientData.ClientSecret != "" && clientData.ClientSecret != client.SecretPlaceholder {
		state.ClientSecret = types.StringValue(clientData.ClientSecret)
	} else if state.ClientSecret.IsUnknown() {
		state.ClientSecret = types.StringNull()
	}

	// Handle list types
	{
		redirectUris, diag := types.ListValueFrom(ctx, types.StringType, clientData.RedirectUris)
		if !diag.HasError() {
			state.RedirectUris = redirectUris
		}
	}

	{
		webOrigins, diag := types.ListValueFrom(ctx, types.StringType, clientData.WebOrigins)
		if !diag.HasError() {
			state.WebOrigins = webOrigins
		}
	}

	{
		grantTypes, diag := types.ListValueFrom(ctx, types.StringType, clientData.GrantTypes)
		if !diag.HasError() {
			state.GrantTypes = grantTypes
		}
	}
}
