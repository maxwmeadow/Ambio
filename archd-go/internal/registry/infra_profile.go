package registry

// An infrastructure profile says what is worth knowing about a resource. It
// is composed in layers: what every resource shares, what every resource of
// its type shares (every SQL database has tables with columns; every host has
// variables to set), then what its provider and service add (an Azure tenant,
// a DynamoDB partition key). People and agents fill the same profile.
//
// A profile has sections and settings. A section lists items of one kind (the
// tables of a database), each with typed attributes; items live in
// infra_contents, where detection writes them too. A setting is one value
// about the resource as a whole; settings live in infra_record_entries.

// RecordField is one typed value: a setting of a resource or an attribute of
// an item. Layer is where it comes from: "resource", "type", "provider" or
// "service".
type RecordField struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Type  string `json:"type"` // text | list | env | integer | boolean
	Group string `json:"group,omitempty"`
	Layer string `json:"layer,omitempty"`
}

// ProfileSection is one kind of item a resource holds.
type ProfileSection struct {
	Kind   string        `json:"kind"`
	Title  string        `json:"title"`
	Item   string        `json:"item"` // singular, for "Add table"
	Fields []RecordField `json:"fields"`
}

// Profile is everything worth recording about one resource.
type Profile struct {
	Sections []ProfileSection `json:"sections"`
	Fields   []RecordField    `json:"fields"`
}

// ServiceRecordField lets a catalog entry add provider-native values.
type ServiceRecordField struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Type  string `json:"type"`
}

// ItemName is what a service calls the items of one section.
type ItemName struct {
	Kind  string `json:"kind"`
	Title string `json:"title"`
	Item  string `json:"item"`
}

type field struct{ key, label, valueType string }

type section struct {
	kind, title, item string
	fields            []field
}

type typeProfile struct {
	sections []section
	settings []field
}

// Shared by every resource, whatever it is.
var resourceSettings = []field{
	{"purpose", "What it is for in this project", "text"},
	{"owner", "Owner or team", "text"},
	{"environments", "Environments it exists in", "list"},
	{"console", "Where to manage it", "text"},
	{"setup", "Setup steps", "list"},
	{"questions", "Open questions", "list"},
}

var notes = field{"notes", "Notes", "text"}

// Shared by every resource of a type.
var typeProfiles = map[string]typeProfile{
	"database": {
		settings: []field{
			{"database", "Database name", "text"},
			{"connection", "Connection variables", "env"},
			{"access", "How code reaches it", "text"},
			{"migrations", "How the schema changes", "text"},
			{"seed", "Seed or fixture data", "text"},
			{"backups", "Backups and recovery", "text"},
		},
	},
	"cache": {
		sections: []section{{"key_pattern", "Cache keys", "cache key", []field{
			{"holds", "What it holds", "text"},
			{"ttl", "Expires after", "text"},
			{"source", "Source of truth", "text"},
			{"invalidation", "Invalidated by", "text"},
			notes,
		}}},
		settings: []field{
			{"connection", "Connection variables", "env"},
			{"eviction", "Eviction policy", "text"},
			{"cold", "What happens when it is empty or down", "text"},
		},
	},
	"queue": {
		sections: []section{{"topic", "Queues and topics", "queue or topic", []field{
			{"payload", "Message shape", "list"},
			{"delivery", "Retries and dead-letter handling", "text"},
			{"ordering", "Ordering and duplicates", "text"},
			notes,
		}}},
		settings: []field{
			{"connection", "Connection variables", "env"},
			{"workers", "How consumers run", "text"},
		},
	},
	"storage": {
		sections: []section{{"bucket", "Buckets and volumes", "bucket or volume", []field{
			{"holds", "What is stored", "text"},
			{"paths", "Prefixes or mount paths", "list"},
			{"access", "Who can read it", "text"},
			{"retention", "Retention and versioning", "text"},
			{"uploads", "How files get in", "text"},
			notes,
		}}},
		settings: []field{
			{"connection", "Connection variables", "env"},
			{"delivery", "How files are served", "text"},
		},
	},
	"search": {
		sections: []section{{"index", "Indexes", "index", []field{
			{"fields", "Document fields", "list"},
			{"filters", "Filters and facets", "list"},
			{"source", "Built from", "text"},
			{"refresh", "Refreshed by", "text"},
			notes,
		}}},
		settings: []field{{"connection", "Connection variables", "env"}},
	},
	"llm": {
		sections: []section{
			{"model", "Models", "model", []field{
				{"purpose", "Used for", "text"},
				{"parameters", "Parameters", "list"},
				{"fallback", "Fallback", "text"},
				{"limits", "Limits and cost notes", "text"},
				notes,
			}},
			{"prompt", "Prompts and tools", "prompt", []field{
				{"purpose", "Used for", "text"},
				{"tools", "Tools it can call", "list"},
				{"output", "Expected output", "text"},
				notes,
			}},
		},
		settings: []field{
			{"credentials", "Credential variables", "env"},
			{"endpoint", "Endpoint", "text"},
			{"client", "SDK or client library", "text"},
			{"data", "What project data is sent", "text"},
			{"evaluation", "How output is checked", "text"},
		},
	},
	"api": {
		sections: []section{
			{"method", "Operations used", "operation", []field{
				{"purpose", "Used for", "text"},
				{"failure", "What happens when it fails", "text"},
				notes,
			}},
			{"webhook", "Webhooks", "webhook", []field{
				{"handler", "Handled by", "text"},
				{"verification", "How it is verified", "text"},
				{"events", "Events handled", "list"},
				notes,
			}},
		},
		settings: []field{
			{"credentials", "Credential variables", "env"},
			{"baseUrl", "Base URL", "text"},
			{"auth", "How requests are authenticated", "text"},
			{"limits", "Rate limits and retries", "text"},
			{"sandbox", "Test or sandbox mode", "text"},
		},
	},
	"auth": {
		sections: []section{
			{"user_pool", "User pools and tenants", "user pool", []field{
				{"signIn", "Sign-in methods", "list"},
				{"selfSignUp", "Self sign-up", "boolean"},
				{"attributes", "User attributes", "list"},
				notes,
			}},
			{"client", "App clients", "app client", []field{
				{"callbacks", "Callback and sign-out URLs", "list"},
				{"scopes", "Scopes", "list"},
				{"usedBy", "Used by", "text"},
				notes,
			}},
			{"role", "Roles and groups", "role", []field{
				{"grants", "What it allows", "text"},
				{"protects", "Routes or actions it protects", "list"},
				notes,
			}},
		},
		settings: []field{
			{"credentials", "Credential variables", "env"},
			{"sessions", "How sessions and tokens work", "text"},
			{"verification", "Where tokens are checked", "text"},
		},
	},
	"platform": {
		sections: []section{
			{"service", "What runs here", "service", []field{
				{"source", "Source folder", "text"},
				{"runtime", "Runtime or image", "text"},
				{"build", "Build command", "text"},
				{"start", "Start command", "text"},
				{"port", "Port", "text"},
				{"health", "Health check", "text"},
				notes,
			}},
			{"function", "Functions", "function", []field{
				{"handler", "Handler", "text"},
				{"runtime", "Runtime", "text"},
				{"trigger", "Triggered by", "text"},
				notes,
			}},
			{"variable", "Variables to set", "variable", []field{
				{"purpose", "What it is for", "text"},
				{"pointsTo", "Points to", "text"},
				{"secret", "Secret", "boolean"},
				{"setIn", "Set in", "list"},
				notes,
			}},
			{"domain", "Domains", "domain", []field{
				{"serves", "Serves", "text"},
				{"dns", "DNS and certificate", "text"},
				notes,
			}},
		},
		settings: []field{
			{"deploys", "What triggers a deploy", "text"},
			{"config", "Deployment config file", "text"},
			{"region", "Region", "text"},
			{"scaling", "Scaling and instance size", "text"},
			{"logs", "Where to read logs", "text"},
			{"rollback", "How to roll back", "text"},
		},
	},
	"observability": {
		sections: []section{
			{"signal", "Signals", "signal", []field{
				{"type", "Logs, metrics, traces or errors", "text"},
				{"emittedBy", "Emitted by", "text"},
				notes,
			}},
			{"alert", "Dashboards and alerts", "dashboard or alert", []field{
				{"watches", "What it watches", "text"},
				{"notifies", "Who it notifies", "text"},
				{"link", "Link", "text"},
				notes,
			}},
		},
		settings: []field{
			{"credentials", "Credential variables", "env"},
			{"sampling", "Sampling and retention", "text"},
			{"scrubbing", "What is kept out of it", "text"},
		},
	},
	"email": {
		sections: []section{
			{"template", "Messages and templates", "message", []field{
				{"trigger", "Sent when", "text"},
				{"variables", "Template variables", "list"},
				{"sender", "Sent from", "text"},
				notes,
			}},
			{"domain", "Sending domains", "sending domain", []field{
				{"dns", "DNS records needed", "list"},
				notes,
			}},
		},
		settings: []field{
			{"credentials", "Credential variables", "env"},
			{"failures", "Bounce and complaint handling", "text"},
			{"local", "What happens in local development", "text"},
		},
	},
	"scheduler": {
		sections: []section{{"schedule", "Scheduled jobs", "job", []field{
			{"cron", "Schedule", "text"},
			{"timezone", "Time zone", "text"},
			{"handler", "Runs", "text"},
			{"touches", "What it touches", "text"},
			{"overlap", "Retries and overlap", "text"},
			notes,
		}}},
		settings: []field{
			{"runner", "Where jobs run", "text"},
			{"failures", "How a failed run is noticed", "text"},
		},
	},
	"flags": {
		sections: []section{{"flag", "Flags", "flag", []field{
			{"purpose", "What it controls", "text"},
			{"variants", "Variants", "list"},
			{"fallback", "Default when unreachable", "text"},
			{"targeting", "Who gets which variant", "text"},
			{"cleanup", "When it can be removed", "text"},
			notes,
		}}},
		settings: []field{{"credentials", "Credential variables", "env"}},
	},
	"realtime": {
		sections: []section{
			{"channel", "Channels", "channel", []field{
				{"access", "Who can join", "text"},
				{"publishers", "Published by", "text"},
				{"subscribers", "Subscribed by", "text"},
				notes,
			}},
			{"event", "Events", "event", []field{
				{"payload", "Payload", "list"},
				{"channel", "Channel", "text"},
				notes,
			}},
		},
		settings: []field{
			{"credentials", "Credential variables", "env"},
			{"replay", "Reconnects and missed messages", "text"},
		},
	},
	"secrets": {
		sections: []section{{"secret", "Secrets", "secret", []field{
			{"purpose", "What it unlocks", "text"},
			{"usedBy", "Used by", "text"},
			{"rotation", "Rotation", "text"},
			notes,
		}}},
		settings: []field{
			{"access", "Who and what can read it", "text"},
			{"delivery", "How it reaches the running code", "text"},
		},
	},
}

// What a narrower type adds, keyed "category/subtype": every SQL database has
// tables with columns, which a vector database does not. It leads the profile,
// followed by what the whole category shares.
var subtypeProfiles = map[string]typeProfile{
	"platform/cdn": {settings: []field{
		{"origin", "Origin", "text"},
		{"caching", "Caching rules", "text"},
		{"purge", "How the cache is cleared", "text"},
	}},
	"platform/container": {settings: []field{
		{"image", "Image and registry", "text"},
		{"cluster", "Cluster", "text"},
		{"resources", "CPU and memory", "text"},
	}},
	"platform/gateway": {
		sections: []section{{"route", "Routes", "route", []field{
			{"target", "Handled by", "text"},
			{"auth", "Who can call it", "text"},
			notes,
		}}},
		settings: []field{{"throttling", "Throttling and quotas", "text"}},
	},
	"platform/workflow": {settings: []field{
		{"definition", "Workflow definition file", "text"},
		{"failures", "Retries and failure handling", "text"},
	}},
	"queue/stream": {settings: []field{
		{"retention", "Retention", "text"},
		{"partitioning", "Partitioning", "text"},
	}},
	"queue/jobs": {settings: []field{
		{"concurrency", "Concurrency", "text"},
		{"dashboard", "Where to inspect jobs", "text"},
	}},
	"queue/workflow": {settings: []field{
		{"versioning", "How running workflows survive a deploy", "text"},
		{"dashboard", "Where to inspect runs", "text"},
	}},
	"queue/events": {settings: []field{
		{"schemas", "Where event schemas live", "text"},
	}},
	"api/speech": {settings: []field{
		{"languages", "Languages", "list"},
		{"mode", "Batch or streaming", "text"},
		{"audio", "Audio formats", "text"},
	}},
	"api/vision": {settings: []field{
		{"inputs", "What images or video are sent", "text"},
		{"thresholds", "Confidence thresholds", "text"},
	}},
	"api/documents": {settings: []field{
		{"documentTypes", "Document types", "list"},
		{"fields", "Fields extracted", "list"},
		{"review", "How low-confidence results are handled", "text"},
	}},
	"api/language": {settings: []field{
		{"languages", "Languages", "list"},
		{"inputs", "What text is sent", "text"},
	}},
	"api/chat": {settings: []field{
		{"identity", "Bot or app identity", "text"},
		{"surfaces", "Where it appears", "list"},
		{"commands", "Commands and interactions", "list"},
	}},
	"api/graphql": {settings: []field{
		{"schema", "Schema file", "text"},
		{"codegen", "Generated client or types", "text"},
		{"subscriptions", "Subscriptions", "text"},
	}},
	"storage/media": {settings: []field{
		{"transformations", "How media is transformed", "text"},
	}},
	"cache/kv": {settings: []field{
		{"maxMemory", "Memory limit", "text"},
		{"shared", "What else shares it", "text"},
	}},
	"database/sql": {
		sections: []section{{"table", "Tables", "table", []field{
			{"columns", "Columns", "list"},
			{"primaryKey", "Primary key", "text"},
			{"foreignKeys", "Foreign keys", "list"},
			{"indexes", "Indexes and constraints", "list"},
			{"holds", "What it holds", "text"},
			notes,
		}}},
		settings: []field{
			{"version", "Engine version", "text"},
			{"extensions", "Extensions", "list"},
			{"schemas", "Schemas", "list"},
		},
	},
	"database/document": {
		sections: []section{{"collection", "Collections", "collection", []field{
			{"fields", "Document fields", "list"},
			{"indexes", "Indexes", "list"},
			{"validation", "Validation", "text"},
			{"holds", "What it holds", "text"},
			notes,
		}}},
	},
	"database/kv": {
		sections: []section{{"key_pattern", "Keys", "key pattern", []field{
			{"holds", "Value shape", "text"},
			{"ttl", "Expires after", "text"},
			notes,
		}}},
	},
	"database/vector": {
		sections: []section{{"collection", "Collections and namespaces", "collection", []field{
			{"embedding", "Embedding model", "text"},
			{"dimensions", "Dimensions", "integer"},
			{"metric", "Distance metric", "text"},
			{"metadata", "Filterable metadata", "list"},
			{"source", "What is embedded", "text"},
			{"refresh", "Indexed by", "text"},
			notes,
		}}},
	},
	"database/timeseries": {
		sections: []section{{"table", "Measurements", "measurement", []field{
			{"tags", "Tags", "list"},
			{"columns", "Fields", "list"},
			{"retention", "Retention and downsampling", "text"},
			{"source", "Written by", "text"},
			notes,
		}}},
	},
	"database/graph": {
		sections: []section{{"collection", "Node labels and relationships", "label or relationship", []field{
			{"fields", "Properties", "list"},
			{"indexes", "Constraints and indexes", "list"},
			notes,
		}}},
	},
	"database/warehouse": {
		sections: []section{{"table", "Tables and views", "table", []field{
			{"columns", "Columns", "list"},
			{"partitioning", "Partitioning and clustering", "text"},
			{"source", "Loaded by", "text"},
			{"freshness", "How fresh it is", "text"},
			notes,
		}}},
		settings: []field{{"schemas", "Datasets or schemas", "list"}},
	},
	"database/wide-column": {
		sections: []section{{"table", "Tables", "table", []field{
			{"partitionKey", "Partition key", "text"},
			{"clusteringKeys", "Clustering keys", "list"},
			{"columns", "Columns", "list"},
			{"queries", "Queries it serves", "list"},
			notes,
		}}},
	},
}

// Added for every resource of one provider, whatever its type: the things a
// provider asks of everything on it. Azure scopes every resource to a tenant,
// subscription and resource group; Cloudflare reaches every resource from a
// Worker through a binding. What one service alone has lives in its catalog
// entry (services/*.json).
var providerSettings = map[string][]field{
	"aws": {
		{"account", "AWS account", "text"},
		{"region", "AWS region", "text"},
		{"definedIn", "Stack or template that defines it", "text"},
		{"access", "IAM role or policy that grants access", "text"},
		{"localAccess", "How code authenticates locally", "text"},
		{"network", "VPC and network access", "text"},
		{"encryption", "Encryption key", "text"},
		{"tags", "Tags", "list"},
	},
	"azure": {
		{"tenant", "Azure tenant", "text"},
		{"subscription", "Azure subscription", "text"},
		{"resourceGroup", "Resource group", "text"},
		{"region", "Azure region", "text"},
		{"tier", "Pricing tier", "text"},
		{"identity", "Managed identity", "text"},
		{"roles", "Role assignments", "list"},
		{"network", "Private endpoint or network rules", "text"},
		{"definedIn", "Template that defines it", "text"},
		{"localAccess", "How code authenticates locally", "text"},
	},
	"gcp": {
		{"project", "Google Cloud project", "text"},
		{"location", "Location", "text"},
		{"serviceAccount", "Service account", "text"},
		{"roles", "IAM roles", "list"},
		{"apis", "APIs that must be enabled", "list"},
		{"definedIn", "Template that defines it", "text"},
		{"localAccess", "How code authenticates locally", "text"},
	},
	"cloudflare": {
		{"account", "Cloudflare account", "text"},
		{"zone", "Zone", "text"},
		{"wrangler", "Wrangler config file", "text"},
		{"environment", "Wrangler environment", "text"},
		{"binding", "Binding name in the Worker", "text"},
		{"local", "How it runs locally", "text"},
	},
	"firebase": {
		{"project", "Firebase project", "text"},
		{"config", "firebase.json file", "text"},
		{"rules", "Security rules file", "text"},
		{"clientConfig", "Where the client config lives", "text"},
		{"emulators", "Emulators used locally", "list"},
	},
	"supabase": {
		{"projectRef", "Supabase project", "text"},
		{"region", "Region", "text"},
		{"keys", "Which keys code uses", "text"},
		{"rls", "Row-level security", "text"},
		{"local", "Local stack and config file", "text"},
		{"migrations", "Migrations directory", "text"},
	},
	"vercel": {
		{"team", "Vercel team", "text"},
		{"project", "Vercel project", "text"},
		{"config", "vercel.json file", "text"},
		{"scopes", "Which environments each variable is set in", "text"},
	},
	"github": {
		{"repository", "Repository", "text"},
		{"organization", "Organization", "text"},
	},
	"microsoft": {
		{"tenant", "Microsoft tenant", "text"},
		{"appRegistration", "App registration", "text"},
		{"permissions", "Permissions and admin consent", "list"},
	},
	"google": {
		{"project", "Google Cloud project", "text"},
		{"oauthClient", "OAuth client", "text"},
	},
	"twilio": {
		{"account", "Account or subaccount", "text"},
		{"region", "Region", "text"},
	},
	"upstash": {
		{"region", "Region", "text"},
		{"transport", "REST or TCP", "text"},
	},
	"apache": {
		{"runs", "Where it runs", "text"},
		{"version", "Version", "text"},
	},
	// A placeholder for a role nothing more specific was detected for.
	"generic": {
		{"product", "Product or implementation", "text"},
		{"runs", "Where it runs", "text"},
	},
}

func toFields(prefix, layer, group string, definitions []field) []RecordField {
	fields := make([]RecordField, 0, len(definitions))
	for _, f := range definitions {
		key := f.key
		if prefix != "" {
			key = prefix + "." + f.key
		}
		fields = append(fields, RecordField{Key: key, Label: f.label, Type: f.valueType, Group: group, Layer: layer})
	}
	return fields
}

// InfraProfile composes the profile of one resource. Keys stay stable when
// captions change: they are how stored values find their field.
func (r *Registry) InfraProfile(category, subtype, provider, service string) Profile {
	profile := Profile{Sections: []ProfileSection{}, Fields: toFields("resource", "resource", "About", resourceSettings)}
	kinds := map[string]bool{}
	addType := func(prefix string, tp typeProfile) {
		for _, s := range tp.sections {
			if kinds[s.kind] {
				continue
			}
			kinds[s.kind] = true
			profile.Sections = append(profile.Sections, ProfileSection{Kind: s.kind, Title: s.title, Item: s.item,
				Fields: toFields("", "type", "", s.fields)})
		}
		profile.Fields = append(profile.Fields, toFields(prefix, "type", "Settings", tp.settings)...)
	}
	if subtype != "" {
		addType(category+"."+subtype, subtypeProfiles[category+"/"+subtype])
	}
	addType(category, typeProfiles[category])
	profile.Fields = append(profile.Fields, toFields(provider, "provider", "Provider", providerSettings[provider])...)

	entry, ok := r.Get(service)
	if !ok {
		return profile
	}
	// A provider that names the same thing differently: DynamoDB is a
	// document database whose collections are tables.
	for i := range profile.Sections {
		s := &profile.Sections[i]
		if named, ok := entry.ItemNames[s.Kind]; ok && (named.Kind == s.Kind || !kinds[named.Kind]) {
			kinds[named.Kind] = true
			s.Kind, s.Title, s.Item = named.Kind, named.Title, named.Item
		}
	}
	for _, f := range entry.RecordFields {
		profile.Fields = append(profile.Fields, RecordField{Key: service + "." + f.Key, Label: f.Label, Type: f.Type, Group: "Provider", Layer: "service"})
	}
	for i := range profile.Sections {
		s := &profile.Sections[i]
		extra := entry.ItemFields[s.Kind]
		if len(extra) == 0 {
			continue
		}
		// Provider attributes lead: a DynamoDB table's keys matter more than
		// the notes every item has.
		own := make([]RecordField, 0, len(extra)+len(s.Fields))
		taken := map[string]bool{}
		for _, f := range extra {
			own = append(own, RecordField{Key: f.Key, Label: f.Label, Type: f.Type, Layer: "service"})
			taken[f.Key] = true
		}
		for _, f := range s.Fields {
			if !taken[f.Key] {
				own = append(own, f)
			}
		}
		s.Fields = own
	}
	return profile
}
