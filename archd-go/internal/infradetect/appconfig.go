package infradetect

import (
	"bytes"
	"regexp"
	"sort"
	"strings"
)

var (
	railsAdapter = regexp.MustCompile(`(?m)^\s*adapter:\s*["']?(\w+)`)
	jdbcURL      = regexp.MustCompile(`jdbc:([a-z0-9]+):`)
	anyURL       = regexp.MustCompile(`[a-z][a-z0-9+.-]*://[^\s"'<>]+`)
	djangoEngine = regexp.MustCompile(`["']ENGINE["']\s*:\s*["']django\.db\.backends\.(\w+)`)
	// Django backends that name a service: channel layers, caches, storages.
	djangoBackend = regexp.MustCompile(`["'](channels_redis|django_redis|django\.core\.cache\.backends\.redis|django\.core\.cache\.backends\.memcached|storages\.backends\.s3|storages\.backends\.gcloud|storages\.backends\.azure_storage)[\w.]*["']`)
)

// Framework adapters and JDBC drivers, by the name the config uses.
var adapterService = map[string]string{
	"postgresql": "postgresql/postgres", "postgis": "postgresql/postgres", "mysql2": "mysql/mysql",
	"mysql": "mysql/mysql", "trilogy": "mysql/mysql", "sqlite3": "sqlite/sqlite", "sqlite": "sqlite/sqlite",
	"sqlserver": "microsoft/sql-server", "mariadb": "mysql/mysql", "postgresql_psycopg2": "postgresql/postgres",
	"mssql": "microsoft/sql-server",
}

var djangoBackends = map[string]string{
	"channels_redis": "redis/redis", "django_redis": "redis/redis", "django.core.cache.backends.redis": "redis/redis",
	"django.core.cache.backends.memcached": "memcached/memcached", "storages.backends.s3": "aws/s3",
	"storages.backends.gcloud": "gcp/gcs", "storages.backends.azure_storage": "azure/blob-storage",
}

// placeholderVar is an environment variable a Spring or Quarkus property
// reads: ${MONGO_DB_URL}, ${DB_PASSWORD:secret}.
var placeholderVar = regexp.MustCompile(`\$\{([A-Z_][A-Z0-9_]*)(?::[^}]*)?\}`)

// frameworkKeys map Spring and Quarkus configuration prefixes to the service
// they configure. An integration that only exists as configuration (Quarkus
// LangChain4j's azure-openai model, Spring Data MongoDB) has no import naming
// the vendor.
var frameworkKeys = []struct{ prefix, service string }{
	{"quarkus.mongodb.", "mongodb/mongodb"}, {"spring.data.mongodb.", "mongodb/mongodb"}, {"spring.mongodb.", "mongodb/mongodb"},
	{"quarkus.redis.", "redis/redis"}, {"spring.data.redis.", "redis/redis"}, {"spring.redis.", "redis/redis"},
	{"quarkus.kafka.", "apache/kafka"}, {"kafka.bootstrap.servers", "apache/kafka"}, {"spring.kafka.", "apache/kafka"},
	{"quarkus.rabbitmq.", "rabbitmq/rabbitmq"}, {"rabbitmq-host", "rabbitmq/rabbitmq"}, {"spring.rabbitmq.", "rabbitmq/rabbitmq"},
	{"quarkus.elasticsearch.", "elastic/elasticsearch"}, {"spring.elasticsearch.", "elastic/elasticsearch"},
	{"quarkus.google.cloud.storage", "gcp/gcs"}, {"quarkus.s3.", "aws/s3"}, {"quarkus.dynamodb.", "aws/dynamodb"},
	{"quarkus.sqs.", "aws/sqs"}, {"quarkus.sns.", "aws/sns"}, {"quarkus.oidc.", "generic/auth"},
	{"spring.cloud.aws.s3.", "aws/s3"}, {"spring.cloud.aws.sqs.", "aws/sqs"}, {"spring.cloud.azure.storage.", "azure/blob-storage"},
	{"spring.cloud.gcp.storage.", "gcp/gcs"}, {"spring.cloud.gcp.pubsub.", "gcp/pubsub"},
	{"spring.cloud.azure.servicebus.", "azure/service-bus"}, {"spring.cloud.azure.cosmos.", "azure/cosmosdb"},
}

// llmProviders map the provider segment of LangChain4j and Spring AI
// configuration and artifacts to services: quarkus.langchain4j.azure-openai,
// spring.ai.anthropic, quarkus-langchain4j-ollama.
var llmProviders = map[string]string{
	"azureopenai": "azure/openai", "azure": "azure/openai", "openai": "openai/api", "anthropic": "anthropic/api",
	"ollama": "ollama/api", "mistralai": "mistral/api", "mistral": "mistral/api", "bedrock": "aws/bedrock",
	"vertexai": "gcp/vertex-ai", "vertexaigemini": "gcp/vertex-ai", "aigemini": "google/gemini", "googleaigemini": "google/gemini",
	"gemini": "google/gemini", "huggingface": "huggingface/api", "watsonx": "", "deepseek": "deepseek/api",
}

var llmKey = regexp.MustCompile(`^(?:quarkus\.langchain4j|langchain4j|spring\.ai)\.([a-z0-9-]+)`)

// llmProviderService is the service a LangChain4j / Spring AI provider name
// stands for ("azure-openai", "vertex-ai-gemini"), "" when unknown.
func llmProviderService(provider string) string {
	key := strings.ReplaceAll(strings.ReplaceAll(provider, "-", ""), "_", "")
	key = strings.TrimPrefix(strings.TrimPrefix(key, "startermodel"), "model")
	if id, ok := llmProviders[key]; ok {
		return id
	}
	return ""
}

// frameworkKeyService is the service a configuration key belongs to, with the
// prefix that says so.
func frameworkKeyService(key string) (string, string) {
	if m := llmKey.FindStringSubmatch(key); m != nil {
		if id := llmProviderService(m[1]); id != "" {
			return id, strings.TrimSuffix(m[0], ".")
		}
	}
	for _, k := range frameworkKeys {
		if strings.HasPrefix(key, k.prefix) {
			return k.service, strings.TrimSuffix(k.prefix, ".")
		}
	}
	return "", ""
}

var (
	propertyLine = regexp.MustCompile(`^\s*(?:%[\w-]+\.)?([A-Za-z0-9_."-]+)\s*[=:]`)
	yamlKeyLine  = regexp.MustCompile(`^(\s*)([A-Za-z0-9_.-]+)\s*:`)
)

// propertyKeys lists the dotted keys of a .properties file (profile prefixes
// like %dev. dropped) or a YAML file (nesting flattened: spring: data:
// mongodb: becomes spring.data.mongodb).
func propertyKeys(body []byte) []string {
	var keys []string
	lines := strings.Split(strings.ReplaceAll(string(body), "\r\n", "\n"), "\n")
	if !bytes.Contains(body, []byte(":\n")) && !bytes.Contains(body, []byte(":\r\n")) {
		for _, line := range lines {
			if m := propertyLine.FindStringSubmatch(line); m != nil {
				keys = append(keys, m[1])
			}
		}
		return keys
	}
	type level struct {
		indent int
		key    string
	}
	var stack []level
	for _, line := range lines {
		m := yamlKeyLine.FindStringSubmatch(line)
		if m == nil || strings.HasPrefix(strings.TrimSpace(line), "#") {
			continue
		}
		indent := len(m[1])
		for len(stack) > 0 && stack[len(stack)-1].indent >= indent {
			stack = stack[:len(stack)-1]
		}
		stack = append(stack, level{indent, m[2]})
		parts := make([]string, len(stack))
		for i, l := range stack {
			parts[i] = l.key
		}
		keys = append(keys, strings.Join(parts, ".")+".")
	}
	return keys
}

// isDjangoSettings is a Django settings module: settings.py, or any module in
// a settings package (settings/production.py).
func isDjangoSettings(relPath string) bool {
	return strings.HasSuffix(relPath, ".py") && (strings.HasSuffix(relPath, "/settings.py") || relPath == "settings.py" ||
		strings.Contains(relPath, "/settings/"))
}

// uncommented drops whole-line comments, so a DATABASES block left commented
// out does not count.
func uncommented(body []byte) []byte {
	var out []string
	for _, line := range strings.Split(string(body), "\n") {
		if t := strings.TrimSpace(line); !strings.HasPrefix(t, "#") && !strings.HasPrefix(t, "//") {
			out = append(out, line)
		} else {
			out = append(out, "")
		}
	}
	return []byte(strings.Join(out, "\n"))
}

// readAppConfig reads the framework config files that name a database or
// broker instead of any import doing so: Rails database.yml, Spring
// application.properties / .yml, .NET appsettings.json. Adapters and JDBC
// drivers name the service; URLs are matched against the registry's patterns.
// Values are read only to recognise the service; nothing is stored but the
// file reference.
func (d *detection) readAppConfig() {
	files := d.configFiles("database.yml", "application.properties", "application.yml", "application.yaml",
		"appsettings.json", "appsettings.Development.json")
	for file := range d.in.Config {
		if isDjangoSettings(file) {
			files = append(files, file)
		}
	}
	sort.Strings(files)
	for _, file := range files {
		body := d.in.Config[file]
		if strings.HasSuffix(file, ".py") || strings.HasSuffix(file, ".properties") || strings.HasSuffix(file, ".yml") {
			body = uncommented(body)
		}
		propose := func(serviceID, detail string) {
			if serviceID == "" {
				return
			}
			s, ok := d.in.Registry.Get(serviceID)
			if !ok {
				return
			}
			p := d.proposal(s)
			p.Evidence = append(p.Evidence, Evidence{Signal: "config", Ref: file, Detail: detail})
			p.DeclaredOnly = false // configured to connect: used, not only declared
		}
		for _, m := range railsAdapter.FindAllSubmatch(body, -1) {
			propose(adapterService[strings.ToLower(string(m[1]))], "adapter "+string(m[1]))
		}
		for _, m := range jdbcURL.FindAllSubmatch(body, -1) {
			propose(adapterService[strings.ToLower(string(m[1]))], "jdbc "+string(m[1]))
		}
		for _, m := range djangoEngine.FindAllSubmatch(body, -1) {
			propose(adapterService[strings.ToLower(string(m[1]))], "Django engine "+string(m[1]))
		}
		for _, m := range djangoBackend.FindAllSubmatch(body, -1) {
			propose(djangoBackends[string(m[1])], "Django backend "+string(m[1]))
		}
		if strings.HasSuffix(file, ".properties") || strings.HasSuffix(file, ".yml") || strings.HasSuffix(file, ".yaml") {
			keys := propertyKeys(body)
			for _, key := range keys {
				if id, prefix := frameworkKeyService(key); id != "" {
					propose(id, prefix)
				}
			}
			for _, m := range placeholderVar.FindAllSubmatch(body, -1) {
				if _, seen := d.envDeclared[string(m[1])]; !seen {
					d.envDeclared[string(m[1])] = file
				}
			}
		}
		for _, url := range anyURL.FindAll(body, -1) {
			for _, s := range d.in.Registry.All() {
				if s.Detect == nil {
					continue
				}
				for _, pattern := range s.Detect.URLPatterns {
					re := compiled(pattern)
					if re != nil && re.Match(url) {
						propose(s.ID, "connection URL")
					}
				}
			}
		}
	}
}
