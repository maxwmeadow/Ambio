package registry

// RecordField defines a shared, user-editable property. Detected resources
// and source evidence use the separate infrastructure contract model.
type RecordField struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Type  string `json:"type"`
	Group string `json:"group"`
}

type recordField struct{ key, label, valueType string }

var baseRecordFields = []recordField{
	{"purpose", "Purpose in this project", "text"},
	{"owner", "Owner or team", "text"},
	{"setup", "Setup steps", "list"},
	{"env", "Environment variable names", "env"},
	{"questions", "Open questions", "list"},
}

var roleRecordFields = map[string][]recordField{
	"database":      {{"database", "Database name", "text"}, {"migrations", "Schema and migrations", "list"}},
	"cache":         {{"keys", "Key patterns", "list"}, {"ttl", "Expiry policy", "text"}, {"invalidation", "Invalidation", "text"}},
	"queue":         {{"topics", "Queues and topics", "list"}, {"contract", "Message contract", "text"}, {"delivery", "Retries and dead-letter handling", "text"}},
	"storage":       {{"resources", "Buckets, shares or volumes", "list"}, {"retention", "Retention and versioning", "text"}, {"paths", "Prefixes, mount paths or attachments", "list"}},
	"search":        {{"indexes", "Indexes", "list"}, {"shape", "Document shape", "text"}, {"refresh", "Indexing and refresh", "text"}},
	"llm":           {{"models", "Models or deployments", "list"}, {"prompts", "Prompt and tool definitions", "list"}, {"fallback", "Fallback model", "text"}},
	"api":           {{"operations", "Operations used", "list"}, {"auth", "Authentication method", "text"}, {"webhooks", "Webhook handlers", "list"}},
	"auth":          {{"clients", "Clients or applications", "list"}, {"callbacks", "Callback routes", "list"}, {"permissions", "Scopes and roles", "list"}, {"signIn", "Sign-in methods", "list"}},
	"platform":      {{"source", "Deployment source", "text"}, {"runtime", "Runtime or image", "text"}, {"build", "Build command", "text"}, {"start", "Start command", "text"}, {"health", "Health check", "text"}},
	"observability": {{"signals", "Logs, metrics and traces", "list"}, {"dashboards", "Dashboards and alerts", "list"}},
	"email":         {{"domains", "Sending domains", "list"}, {"templates", "Templates and triggers", "list"}, {"feedback", "Delivery and bounce handling", "text"}},
	"scheduler":     {{"schedule", "Schedule and time zone", "text"}, {"handler", "Job entry point", "text"}, {"retry", "Retry and overlap policy", "text"}},
	"flags":         {{"flags", "Flags and variants", "list"}, {"targeting", "Targeting and defaults", "text"}},
	"realtime":      {{"channels", "Channels", "list"}, {"events", "Events and payloads", "list"}, {"access", "Authorization and replay", "text"}},
	"secrets":       {{"references", "Secret names or paths", "list"}, {"access", "Access and rotation policy", "text"}},
}

var databaseRecordFields = map[string][]recordField{
	"sql":      {{"schemas", "Schemas and tables", "list"}, {"constraints", "Keys, constraints and indexes", "list"}},
	"document": {{"collections", "Collections or tables", "list"}, {"validation", "Document models and validation", "text"}, {"indexes", "Keys and indexes", "list"}},
	"kv":       {{"partitioning", "Keys and partitioning", "text"}, {"expiry", "Expiry", "text"}},
	"vector":   {{"collections", "Collections and namespaces", "list"}, {"embedding", "Embedding model", "text"}, {"dimensions", "Embedding dimensions", "integer"}, {"metric", "Distance metric", "text"}},
	"timeseries": {{"measurements", "Measurements and tags", "list"},
		{"retention", "Retention and downsampling", "text"}},
	"graph":    {{"entities", "Node labels and relationship types", "list"}, {"constraints", "Constraints and indexes", "list"}},
	"columnar": {{"tables", "Tables and partitions", "list"}, {"ingestion", "Ingestion and materialization", "text"}},
}

var providerRecordFields = map[string][]recordField{
	"aws":   {{"account", "AWS account", "text"}, {"region", "AWS region", "text"}},
	"azure": {{"tenant", "Azure tenant", "text"}, {"subscription", "Azure subscription", "text"}, {"resourceGroup", "Azure resource group", "text"}, {"region", "Azure region", "text"}},
	"gcp":   {{"project", "Google Cloud project", "text"}, {"location", "Google Cloud location", "text"}},
}

// ServiceRecordField lets each catalog entry add provider-native properties.
type ServiceRecordField struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Type  string `json:"type"`
}

// InfraRecordFields composes a resource's shared, role, subtype, provider
// and service properties. Keys remain stable when field captions change.
func (r *Registry) InfraRecordFields(category, subtype, provider, service string) []RecordField {
	fields := []RecordField{}
	add := func(prefix, group string, definitions []recordField) {
		for _, field := range definitions {
			fields = append(fields, RecordField{Key: prefix + "." + field.key, Label: field.label, Type: field.valueType, Group: group})
		}
	}
	add("resource", "Project", baseRecordFields)
	add(category, "Type", roleRecordFields[category])
	if category == "database" {
		add("database."+subtype, "Type", databaseRecordFields[subtype])
	}
	add(provider, "Provider", providerRecordFields[provider])
	if entry, ok := r.Get(service); ok {
		for _, field := range entry.RecordFields {
			fields = append(fields, RecordField{Key: service + "." + field.Key, Label: field.Label, Type: field.Type, Group: "Service"})
		}
	}
	return fields
}
