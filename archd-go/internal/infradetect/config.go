package infradetect

import (
	"bufio"
	"bytes"
	"encoding/json"
	"path"
	"regexp"
	"sort"
	"strings"
)

// ConfigNames are the project files detection reads, by file name, in any
// folder of the project (a monorepo keeps them per service). Workflow files
// are matched by directory, SQL files and ORM schemas by extension.
var ConfigNames = map[string]bool{
	"package.json": true, "requirements.txt": true, "pyproject.toml": true, "go.mod": true,
	".env.example": true, ".env.sample": true, ".env.template": true, ".env": true, ".env.local": true, ".env.development": true,
	"docker-compose.yml": true, "docker-compose.yaml": true, "compose.yml": true, "compose.yaml": true,
	"vercel.json": true, "fly.toml": true, "netlify.toml": true, "render.yaml": true, "railway.json": true, "railway.toml": true,
	"Dockerfile": true, "Procfile": true,
	"pom.xml": true, "build.gradle": true, "build.gradle.kts": true, "Gemfile": true, "Cargo.toml": true,
	"build.sbt": true, "composer.json": true, "Package.swift": true, "mix.exs": true,
	"database.yml": true, "application.properties": true, "application.yml": true, "application.yaml": true,
	"appsettings.json": true, "appsettings.Development.json": true,
	// Infrastructure as code and the platform files that name what they run.
	"serverless.yml": true, "serverless.yaml": true, "wrangler.toml": true, "wrangler.json": true, "wrangler.jsonc": true,
	"firebase.json": true, "app.yaml": true, "apprunner.yaml": true, "amplify.yml": true, "amplify.yaml": true,
	"staticwebapp.config.json": true, "host.json": true, "azure.yaml": true, "azuredeploy.json": true, "mainTemplate.json": true,
	"Chart.yaml": true, "kustomization.yaml": true, "kustomization.yml": true,
	// CI files whose deploy steps name where the project runs.
	".gitlab-ci.yml": true, "cloudbuild.yaml": true, "cloudbuild.yml": true, "azure-pipelines.yml": true,
	"buildspec.yml": true, "bitbucket-pipelines.yml": true,
}

// WantsConfig reports whether detection reads a file at this relative path.
func WantsConfig(relPath string) bool {
	name := path.Base(relPath)
	if ConfigNames[name] || strings.HasPrefix(name, "Dockerfile.") || strings.HasSuffix(name, ".csproj") {
		return true
	}
	if strings.HasSuffix(name, ".sql") || name == "schema.prisma" || isRequirementsFile(relPath) || isDjangoSettings(relPath) {
		return true
	}
	if strings.HasSuffix(name, ".tf") || strings.HasSuffix(name, ".bicep") || isTemplateName(relPath) || isKubernetesPath(relPath) || isVaultTemplate(relPath) {
		return true
	}
	dir := path.Dir(relPath)
	ext := path.Ext(relPath)
	return dir == ".github/workflows" && (ext == ".yml" || ext == ".yaml")
}

// configFiles lists the loaded config files with one of these names, root
// first, then by path.
func (d *detection) configFiles(names ...string) []string {
	want := map[string]bool{}
	for _, name := range names {
		want[name] = true
	}
	var out []string
	for file := range d.in.Config {
		if want[path.Base(file)] {
			out = append(out, file)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		di, dj := strings.Count(out[i], "/"), strings.Count(out[j], "/")
		if di != dj {
			return di < dj
		}
		return out[i] < out[j]
	})
	return out
}

var envLine = regexp.MustCompile(`^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=`)

// readEnvFiles records declared variable names. Only names are read: the part
// after "=" is never looked at, let alone stored.
func (d *detection) readEnvFiles() {
	examples := []string{".env.example", ".env.sample", ".env.template"}
	locals := []string{".env", ".env.local", ".env.development"}
	scan := func(file string, into func(name string, line int)) {
		body, ok := d.in.Config[file]
		if !ok {
			return
		}
		scanner := bufio.NewScanner(bytes.NewReader(body))
		line := 0
		for scanner.Scan() {
			line++
			if m := envLine.FindStringSubmatch(scanner.Text()); m != nil {
				into(m[1], line)
			}
		}
	}
	for _, file := range d.configFiles(examples...) {
		scan(file, func(name string, line int) {
			if _, seen := d.envDeclared[name]; !seen {
				d.envDeclared[name] = ref(file, line)
			}
		})
	}
	for _, file := range d.configFiles(locals...) {
		scan(file, func(name string, line int) { d.envPresent[name] = true })
	}
}

// readManifests proposes services a manifest declares that no file loads -
// low-confidence, labelled declared-only so the canvas can say so.
func (d *detection) readManifests() {
	type declaration struct{ pkg, file string }
	declared := map[string][]declaration{} // family → packages, with the manifest naming them
	for _, file := range d.configFiles("package.json") {
		var manifest struct {
			Dependencies map[string]string `json:"dependencies"`
		}
		if json.Unmarshal(d.in.Config[file], &manifest) == nil {
			for name := range manifest.Dependencies {
				declared["js"] = append(declared["js"], declaration{name, file})
			}
		}
	}
	for file := range d.in.Config {
		if !isRequirementsFile(file) {
			continue
		}
		for _, raw := range strings.Split(string(d.in.Config[file]), "\n") {
			name := strings.TrimSpace(strings.SplitN(raw, "#", 2)[0])
			if strings.HasPrefix(name, "-") {
				continue // -r base.txt, --index-url
			}
			name = requirementName.ReplaceAllString(name, "")
			if name != "" {
				declared["py"] = append(declared["py"], declaration{name, file})
			}
		}
	}
	for _, file := range d.configFiles("pyproject.toml") {
		for _, name := range pyprojectDependencies(d.in.Config[file]) {
			declared["py"] = append(declared["py"], declaration{name, file})
		}
	}
	for _, file := range d.configFiles("go.mod") {
		for _, raw := range strings.Split(string(d.in.Config[file]), "\n") {
			fields := strings.Fields(strings.TrimPrefix(strings.TrimSpace(raw), "require "))
			if len(fields) >= 2 && strings.Contains(fields[0], ".") && !strings.HasPrefix(fields[0], "module") {
				declared["go"] = append(declared["go"], declaration{fields[0], file})
			}
		}
	}
	for _, file := range d.configFiles("pom.xml") {
		for _, m := range pomDependency.FindAllSubmatch(d.in.Config[file], -1) {
			declared["java"] = append(declared["java"], declaration{string(m[1]), file})
		}
	}
	for _, file := range d.configFiles("build.gradle", "build.gradle.kts") {
		for _, m := range gradleDependency.FindAllSubmatch(d.in.Config[file], -1) {
			declared["java"] = append(declared["java"], declaration{string(m[1]), file})
		}
	}
	for _, file := range d.configFiles("build.sbt") {
		for _, m := range sbtDependency.FindAllSubmatch(d.in.Config[file], -1) {
			declared["java"] = append(declared["java"], declaration{string(m[1]), file})
		}
	}
	for _, file := range d.configFiles("composer.json") {
		var manifest struct {
			Require map[string]string `json:"require"`
		}
		if json.Unmarshal(d.in.Config[file], &manifest) == nil {
			for name := range manifest.Require {
				declared["php"] = append(declared["php"], declaration{name, file})
			}
		}
	}
	for _, file := range d.configFiles("Package.swift") {
		for _, m := range swiftProduct.FindAllSubmatch(d.in.Config[file], -1) {
			declared["swift"] = append(declared["swift"], declaration{string(m[1]), file})
		}
	}
	for _, file := range d.configFiles("mix.exs") {
		for _, m := range mixDependency.FindAllSubmatch(d.in.Config[file], -1) {
			declared["ex"] = append(declared["ex"], declaration{string(m[1]), file})
		}
	}
	for file := range d.in.Config {
		if strings.HasSuffix(file, ".csproj") {
			for _, m := range nugetReference.FindAllSubmatch(d.in.Config[file], -1) {
				declared["cs"] = append(declared["cs"], declaration{string(m[1]), file})
			}
		}
	}
	for _, file := range d.configFiles("Gemfile") {
		for _, m := range gemLine.FindAllSubmatch(d.in.Config[file], -1) {
			declared["rb"] = append(declared["rb"], declaration{string(m[1]), file})
		}
	}
	for _, file := range d.configFiles("Cargo.toml") {
		inDeps := false
		for _, raw := range strings.Split(string(d.in.Config[file]), "\n") {
			line := strings.TrimSpace(raw)
			if strings.HasPrefix(line, "[") {
				inDeps = strings.Contains(line, "dependencies")
				continue
			}
			if m := cargoDependency.FindStringSubmatch(line); inDeps && m != nil {
				declared["rs"] = append(declared["rs"], declaration{strings.ReplaceAll(m[1], "-", "_"), file})
			}
		}
	}
	// A package a file loads was already attributed by what that file names:
	// openai loaded only as Groq's client is not an unused OpenAI.
	loadedPackages := map[string]bool{}
	for _, use := range d.in.Packages {
		if f, ok := d.files[use.FileID]; ok {
			loadedPackages[languageFamily(f.Language)+"|"+use.Package] = true
		}
	}
	for family, packages := range declared {
		sort.Slice(packages, func(i, j int) bool { return packages[i].pkg+packages[i].file < packages[j].pkg+packages[j].file })
		for _, decl := range packages {
			candidates := d.servicesForPackage(family, decl.pkg)
			if len(candidates) != 1 {
				continue
			}
			if _, attributed := d.proposals[candidates[0].ID]; !attributed && loadedPackages[family+"|"+decl.pkg] {
				continue
			}
			service := candidates[0]
			existing, loaded := d.proposals[service.ID]
			if loaded && (len(existing.Edges) > 0 || !existing.DeclaredOnly) {
				existing.Evidence = append(existing.Evidence, Evidence{Signal: "package", Ref: decl.file, Detail: decl.pkg})
				continue
			}
			p := d.proposal(service)
			p.DeclaredOnly = true
			p.Evidence = append(p.Evidence, Evidence{Signal: "package", Ref: decl.file, Detail: decl.pkg + " (declared, not loaded by any file)"})
		}
	}
	d.readFrameworkArtifacts()
}

var (
	jvmArtifact = regexp.MustCompile(`<artifactId>([\w.-]+)</artifactId>|['"][\w.-]+:([\w.-]+)(?::[^'"]*)?['"]`)
	// LangChain4j and Spring AI artifacts name their model provider.
	llmArtifact = regexp.MustCompile(`^(?:quarkus-)?langchain4j-([a-z0-9-]+?)(?:-spring-boot-starter)?$|^spring-ai-(?:starter-model-)?([a-z0-9-]+?)(?:-spring-boot-starter)?$`)
	// Framework extensions whose artifact names the service they connect to.
	frameworkArtifacts = []struct {
		pattern *regexp.Regexp
		service string
	}{
		{regexp.MustCompile(`^(quarkus-mongodb-(client|panache)|spring-boot-starter-data-mongodb(-reactive)?)$`), "mongodb/mongodb"},
		{regexp.MustCompile(`^(quarkus-redis-client|spring-boot-starter-data-redis(-reactive)?)$`), "redis/redis"},
		{regexp.MustCompile(`^(quarkus-(messaging|smallrye-reactive-messaging)-kafka|spring-kafka)$`), "apache/kafka"},
		{regexp.MustCompile(`^(quarkus-(messaging|smallrye-reactive-messaging)-rabbitmq|spring-boot-starter-amqp)$`), "rabbitmq/rabbitmq"},
		{regexp.MustCompile(`^(quarkus-jdbc-postgresql|quarkus-reactive-pg-client)$`), "postgresql/postgres"},
		{regexp.MustCompile(`^(quarkus-jdbc-mysql|quarkus-reactive-mysql-client)$`), "mysql/mysql"},
		{regexp.MustCompile(`^quarkus-jdbc-mssql$`), "microsoft/sql-server"},
		{regexp.MustCompile(`^quarkus-google-cloud-storage$`), "gcp/gcs"},
		{regexp.MustCompile(`^(quarkus-amazon-s3|spring-cloud-aws-starter-s3)$`), "aws/s3"},
		{regexp.MustCompile(`^(quarkus-amazon-dynamodb|spring-cloud-aws-starter-dynamodb)$`), "aws/dynamodb"},
		{regexp.MustCompile(`^(quarkus-amazon-sqs|spring-cloud-aws-starter-sqs)$`), "aws/sqs"},
		{regexp.MustCompile(`^(quarkus-elasticsearch-rest-client|spring-boot-starter-data-elasticsearch)$`), "elastic/elasticsearch"},
	}
)

// readFrameworkArtifacts reads the Quarkus and Spring extensions a Maven or
// Gradle build declares: quarkus-langchain4j-azure-openai is Azure OpenAI,
// quarkus-mongodb-client MongoDB, though no import names the vendor.
func (d *detection) readFrameworkArtifacts() {
	files := d.configFiles("pom.xml", "build.gradle", "build.gradle.kts")
	for _, file := range files {
		body := d.in.Config[file]
		for _, m := range jvmArtifact.FindAllSubmatchIndex(body, -1) {
			artifact := ""
			if m[2] >= 0 {
				artifact = string(body[m[2]:m[3]])
			} else if m[4] >= 0 {
				artifact = string(body[m[4]:m[5]])
			}
			id := ""
			if lm := llmArtifact.FindStringSubmatch(artifact); lm != nil {
				id = llmProviderService(lm[1] + lm[2])
			}
			for _, fa := range frameworkArtifacts {
				if id == "" && fa.pattern.MatchString(artifact) {
					id = fa.service
				}
			}
			s, ok := d.in.Registry.Get(id)
			if id == "" || !ok {
				continue
			}
			if existing := d.proposals[s.ID]; existing != nil {
				existing.Evidence = append(existing.Evidence, Evidence{Signal: "package", Ref: file, Detail: artifact})
				continue
			}
			p := d.proposal(s)
			p.DeclaredOnly = true
			p.Evidence = append(p.Evidence, Evidence{Signal: "package", Ref: ref(file, lineAt(body, m[0])), Detail: artifact + " (declared)"})
		}
	}
}

var (
	pomDependency    = regexp.MustCompile(`(?s)<dependency>\s*<groupId>([^<]+)</groupId>`)
	gradleDependency = regexp.MustCompile(`(?m)^\s*(?:implementation|api|compile|runtimeOnly)\s*\(?\s*['"]([\w.-]+):`)
	nugetReference   = regexp.MustCompile(`<PackageReference\s+Include="([^"]+)"`)
	gemLine          = regexp.MustCompile(`(?m)^\s*gem\s+['"]([\w.-]+)['"]`)
	cargoDependency  = regexp.MustCompile(`^([A-Za-z0-9_-]+)\s*=`)
	// "com.stripe" % "stripe-java" % "26.0.0" / "org.typelevel" %% "cats-core" % ...
	sbtDependency = regexp.MustCompile(`"([\w.-]+)"\s*%%?%?\s*"`)
	// .product(name: "Supabase", package: "supabase-swift")
	swiftProduct = regexp.MustCompile(`\.product\(\s*name:\s*"([\w.-]+)"`)
	// {:stripity_stripe, "~> 3.0"}
	mixDependency = regexp.MustCompile(`\{\s*:([a-z][\w]*)\s*,`)
)

var requirementName = regexp.MustCompile(`[<>=!~\[; @].*$`)

// isRequirementsFile is a pip requirements file: requirements.txt,
// requirements-gpu.txt, requirements/base.txt.
func isRequirementsFile(relPath string) bool {
	name := path.Base(relPath)
	if path.Ext(name) != ".txt" {
		return false
	}
	return strings.HasPrefix(name, "requirements") || path.Base(path.Dir(relPath)) == "requirements"
}

var (
	tomlTable   = regexp.MustCompile(`^\s*\[\[?([^\]]+)\]\]?\s*$`)
	tomlArray   = regexp.MustCompile(`^\s*([A-Za-z0-9_.-]+)\s*=\s*\[(.*)$`)
	tomlKey     = regexp.MustCompile(`^\s*([A-Za-z0-9_.-]+)\s*=`)
	tomlStrings = regexp.MustCompile(`["']([^"']+)["']`)
)

// pyprojectDependencies lists the packages a pyproject.toml depends on: PEP
// 621 [project] dependencies and optional-dependencies, PEP 735
// [dependency-groups], and Poetry's dependency tables. Not a TOML parser.
func pyprojectDependencies(body []byte) []string {
	var out []string
	table := ""
	inArray := false
	add := func(spec string) {
		if name := requirementName.ReplaceAllString(strings.TrimSpace(spec), ""); name != "" && name != "python" {
			out = append(out, name)
		}
	}
	for _, raw := range strings.Split(strings.ReplaceAll(string(body), "\r\n", "\n"), "\n") {
		line := strings.SplitN(raw, "#", 2)[0]
		if inArray {
			for _, m := range tomlStrings.FindAllStringSubmatch(line, -1) {
				add(m[1])
			}
			if strings.Contains(line, "]") {
				inArray = false
			}
			continue
		}
		if m := tomlTable.FindStringSubmatch(line); m != nil {
			table = strings.TrimSpace(m[1])
			continue
		}
		poetry := strings.HasPrefix(table, "tool.poetry") && strings.HasSuffix(table, "dependencies")
		arrays := table == "project" || table == "project.optional-dependencies" || table == "dependency-groups" ||
			table == "tool.uv" || table == "tool.pdm.dev-dependencies"
		if m := tomlArray.FindStringSubmatch(line); m != nil && arrays &&
			(table != "project" || m[1] == "dependencies") && (table != "tool.uv" || m[1] == "dev-dependencies") {
			for _, s := range tomlStrings.FindAllStringSubmatch(m[2], -1) {
				add(s[1])
			}
			inArray = !strings.Contains(m[2], "]")
			continue
		}
		if m := tomlKey.FindStringSubmatch(line); m != nil && poetry {
			add(m[1])
		}
	}
	return out
}

// Compose images and what they stand in for locally. A service entry names a
// registry id; a category entry attaches to whichever node fills that role,
// and "provider:aws" to every node of that provider (LocalStack emulates all
// of AWS).
var composeImages = []struct {
	pattern  *regexp.Regexp
	service  string
	category string
	kind     string
}{
	{regexp.MustCompile(`(^|/)(postgres|postgis|postgresql|pgvector)$`), "postgresql/postgres", "", "local-service"},
	{regexp.MustCompile(`(^|/)(mysql|mariadb)$`), "mysql/mysql", "", "local-service"},
	{regexp.MustCompile(`(^|/)mongo(db)?$`), "mongodb/mongodb", "", "local-service"},
	{regexp.MustCompile(`(^|/)(redis|valkey|redis-stack)$`), "redis/redis", "", "local-service"},
	{regexp.MustCompile(`(^|/)minio$`), "aws/s3", "", "emulator"},
	{regexp.MustCompile(`(^|/)localstack(-pro)?$`), "", "provider:aws", "emulator"},
	{regexp.MustCompile(`(^|/)dynamodb-local$`), "aws/dynamodb", "", "emulator"},
	{regexp.MustCompile(`(^|/)fake-gcs-server$`), "gcp/gcs", "", "emulator"},
	{regexp.MustCompile(`(^|/)azurite$`), "azure/blob-storage", "", "emulator"},
	{regexp.MustCompile(`(^|/)(azure-cosmos-emulator|azure-cosmosdb-emulator)$`), "azure/cosmosdb", "", "emulator"},
	{regexp.MustCompile(`(^|/)(mssql/server|azure-sql-edge)$`), "microsoft/sql-server", "", "local-service"},
	{regexp.MustCompile(`(^|/)(cockroach|cockroachdb)$`), "cockroachdb/cockroachdb", "", "local-service"},
	{regexp.MustCompile(`(^|/)(cassandra|scylla)$`), "apache/cassandra", "", "local-service"},
	{regexp.MustCompile(`(^|/)neo4j$`), "neo4j/neo4j", "", "local-service"},
	{regexp.MustCompile(`(^|/)memcached$`), "memcached/memcached", "", "local-service"},
	{regexp.MustCompile(`(^|/)(nats|nats-streaming)$`), "nats/nats", "", "local-service"},
	{regexp.MustCompile(`(^|/)influxdb$`), "influxdata/influxdb", "", "local-service"},
	{regexp.MustCompile(`(^|/)typesense$`), "typesense/typesense", "", "local-service"},
	{regexp.MustCompile(`(^|/)(auto-setup|temporal)$`), "temporal/temporal", "", "local-service"},
	{regexp.MustCompile(`(^|/)keycloak$`), "keycloak/auth", "", "local-service"},
	{regexp.MustCompile(`(^|/)ollama$`), "ollama/api", "", "local-service"},
	{regexp.MustCompile(`(^|/)(ros|ros2|ros-[a-z]+|ros2-[a-z]+)$`), "ros/ros2", "", "local-service"},
	{regexp.MustCompile(`(^|/)(lichtblick|foxglove-studio)$|(^|/)foxglove/studio$`), "foxglove/foxglove", "", "local-service"},
	{regexp.MustCompile(`(^|/)vault$`), "hashicorp/vault", "", "local-service"},
	{regexp.MustCompile(`(^|/)stripe-mock$`), "stripe/api", "", "emulator"},
	{regexp.MustCompile(`(^|/)(mailpit|mailhog|maildev)$`), "", "email", "emulator"},
	{regexp.MustCompile(`(^|/)elasticsearch$`), "elastic/elasticsearch", "", "local-service"},
	{regexp.MustCompile(`(^|/)meilisearch$`), "meilisearch/meilisearch", "", "local-service"},
	{regexp.MustCompile(`(^|/)rabbitmq$`), "rabbitmq/rabbitmq", "", "local-service"},
	{regexp.MustCompile(`(^|/)(cp-kafka|kafka)$`), "apache/kafka", "", "local-service"},
	{regexp.MustCompile(`(^|/)clickhouse(-server)?$`), "clickhouse/clickhouse", "", "local-service"},
	{regexp.MustCompile(`(^|/)chroma$`), "chroma/chroma", "", "local-service"},
	{regexp.MustCompile(`(^|/)qdrant$`), "qdrant/qdrant", "", "local-service"},
	{regexp.MustCompile(`(^|/)weaviate$`), "weaviate/weaviate", "", "local-service"},
	{regexp.MustCompile(`(^|/)milvus$`), "milvus/milvus", "", "local-service"},
}

type composeService struct {
	name  string
	image string
	line  int
	// build context and Dockerfile, relative to the compose file's folder.
	context, dockerfile string
	// env are the variable names the service sets (never their values).
	env []composeEnv
}

type composeEnv struct {
	name string
	line int
}

var (
	composeEnvMap  = regexp.MustCompile(`^([A-Za-z_][A-Za-z0-9_]*)\s*:`)
	composeEnvList = regexp.MustCompile(`^-\s*["']?([A-Za-z_][A-Za-z0-9_]*)(?:=|["']?$)`)
	composeVarRef  = regexp.MustCompile(`\$\{([A-Z_][A-Z0-9_]*)(?::?[-?][^}]*)?\}`)
)

// parseCompose reads service names, images, build folders and the names of
// the variables each service sets from a compose file. It is an indentation
// scanner, not a YAML parser: compose files are regular enough, and archd
// takes no YAML dependency for a few fields.
func parseCompose(body []byte) []composeService {
	var out []composeService
	scanner := bufio.NewScanner(bytes.NewReader(body))
	inServices := false
	serviceIndent := -1
	line := 0
	var current *composeService
	block, blockIndent := "", -1 // the service key being read: build, environment
	for scanner.Scan() {
		line++
		text := scanner.Text()
		trimmed := strings.TrimSpace(text)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		indent := len(text) - len(strings.TrimLeft(text, " "))
		if indent == 0 {
			inServices = trimmed == "services:"
			serviceIndent = -1
			continue
		}
		if !inServices {
			continue
		}
		if serviceIndent < 0 {
			serviceIndent = indent
		}
		if indent == serviceIndent && strings.HasSuffix(trimmed, ":") {
			out = append(out, composeService{name: strings.TrimSuffix(trimmed, ":"), line: line})
			current = &out[len(out)-1]
			block, blockIndent = "", -1
			continue
		}
		if current == nil || indent <= serviceIndent {
			continue
		}
		if block != "" && indent <= blockIndent {
			block, blockIndent = "", -1
		}
		switch {
		case block == "environment":
			if m := composeEnvMap.FindStringSubmatch(trimmed); m != nil {
				current.env = append(current.env, composeEnv{m[1], line})
			} else if m := composeEnvList.FindStringSubmatch(trimmed); m != nil {
				current.env = append(current.env, composeEnv{m[1], line})
			}
			continue
		case block == "build":
			if value, ok := strings.CutPrefix(trimmed, "context:"); ok {
				current.context = strings.Trim(strings.TrimSpace(value), `"'`)
			} else if value, ok := strings.CutPrefix(trimmed, "dockerfile:"); ok {
				current.dockerfile = strings.Trim(strings.TrimSpace(value), `"'`)
			}
			continue
		}
		if trimmed == "environment:" || trimmed == "build:" {
			block, blockIndent = strings.TrimSuffix(trimmed, ":"), indent
			continue
		}
		if value, ok := strings.CutPrefix(trimmed, "build:"); ok {
			current.context = strings.Trim(strings.TrimSpace(value), `"'`)
			continue
		}
		if strings.HasPrefix(trimmed, "image:") {
			image := strings.Trim(strings.TrimSpace(strings.TrimPrefix(trimmed, "image:")), `"'`)
			if at := strings.LastIndex(image, ":"); at > strings.LastIndex(image, "/") {
				image = image[:at]
			}
			current.image = image
			current.line = line
		}
	}
	return out
}

// composeFiles are the compose files detection read, root first.
func (d *detection) composeFiles() []string {
	return d.configFiles("docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml")
}

// readComposeEnv declares the variables compose sets or passes through
// (HF_TOKEN: ${HF_TOKEN}): names only, values are never kept.
func (d *detection) readComposeEnv() {
	for _, file := range d.composeFiles() {
		body := d.in.Config[file]
		declare := func(name string, line int) {
			if _, seen := d.envDeclared[name]; !seen {
				d.envDeclared[name] = ref(file, line)
			}
		}
		for _, svc := range parseCompose(body) {
			for _, env := range svc.env {
				declare(env.name, env.line)
			}
		}
		for _, m := range composeVarRef.FindAllSubmatchIndex(body, -1) {
			declare(string(body[m[2]:m[3]]), lineAt(body, m[0]))
		}
	}
}

// composeBuilds maps each Dockerfile a compose service builds to the folder
// it builds from: Quarkus keeps src/main/docker/Dockerfile.jvm but builds
// the backend folder.
// composeBuilds maps each Dockerfile compose builds to its context, and to
// the name of the first compose service that builds it.
func (d *detection) composeBuilds() (map[string]string, map[string]string) {
	out := map[string]string{}
	names := map[string]string{}
	for _, file := range d.composeFiles() {
		base := path.Dir(file)
		for _, svc := range parseCompose(d.in.Config[file]) {
			if svc.context == "" {
				continue
			}
			dockerfile, context := composeBuild(base, svc)
			if _, known := out[dockerfile]; dockerfile != "" && !known {
				out[dockerfile] = context
				names[dockerfile] = svc.name
			}
		}
	}
	return out, names
}

func composeBuild(base string, svc composeService) (dockerfile, context string) {
	if svc.context == "" || strings.ContainsAny(svc.context+svc.dockerfile, "$:\\") ||
		strings.HasPrefix(svc.context, "/") || strings.HasPrefix(svc.dockerfile, "/") {
		return "", ""
	}
	context = path.Join(base, svc.context)
	dockerfile = svc.dockerfile
	if dockerfile == "" {
		dockerfile = "Dockerfile"
	}
	dockerfile = path.Join(context, dockerfile)
	if context == ".." || strings.HasPrefix(context, "../") || strings.HasPrefix(dockerfile, "../") {
		return "", ""
	}
	return dockerfile, context
}

// readConfig reads compose, platform and CI files.
func (d *detection) readConfig() {
	for _, file := range d.composeFiles() {
		body := d.in.Config[file]
		for _, svc := range parseCompose(body) {
			if svc.image == "" {
				continue
			}
			for _, known := range composeImages {
				if !known.pattern.MatchString(svc.image) {
					continue
				}
				impl := Implementation{Environment: "local", Kind: known.kind, Ref: "compose:" + svc.name,
					Evidence: ref(file, svc.line), Source: "parser"}
				if known.service != "" {
					if s, ok := d.in.Registry.Get(known.service); ok {
						p := d.proposal(s)
						p.Implementations = append(p.Implementations, impl)
						p.Evidence = append(p.Evidence, Evidence{Signal: "config", Ref: ref(file, svc.line), Detail: "image " + svc.image})
					}
				} else {
					provider, byProvider := strings.CutPrefix(known.category, "provider:")
					for _, p := range d.proposals {
						if (byProvider && p.Provider == provider) || (!byProvider && p.Category == known.category) {
							p.Implementations = append(p.Implementations, impl)
						}
					}
				}
				break
			}
		}
	}
	d.readVercel()
	d.readWorkflows()
	d.readAppConfig()
	d.readHosting()
}

func (d *detection) readVercel() {
	body, ok := d.in.Config["vercel.json"]
	if !ok {
		return
	}
	var config struct {
		Functions map[string]json.RawMessage `json:"functions"`
		Crons     []struct {
			Path     string `json:"path"`
			Schedule string `json:"schedule"`
		} `json:"crons"`
	}
	_ = json.Unmarshal(body, &config)
	if s, ok := d.in.Registry.Get("vercel/platform"); ok {
		p := d.proposal(s)
		p.Evidence = append(p.Evidence, Evidence{Signal: "config", Ref: "vercel.json"})
		for entry := range config.Functions {
			for _, f := range d.in.Files {
				if f.RelPath == entry || matchGlob(entry, f.RelPath) {
					line := lineAt(body, bytes.Index(body, []byte(`"`+entry+`"`)))
					p.Edges = append(p.Edges, Edge{FileID: f.ID, Kind: "RUNS_ON", Evidence: ref("vercel.json", line)})
				}
			}
		}
	}
	if len(config.Crons) == 0 {
		return
	}
	s, ok := d.in.Registry.Get("vercel/cron")
	if !ok {
		return
	}
	p := d.proposal(s)
	p.Evidence = append(p.Evidence, Evidence{Signal: "config", Ref: "vercel.json", Detail: "crons"})
	for _, cron := range config.Crons {
		line := lineAt(body, bytes.Index(body, []byte(`"`+cron.Path+`"`)))
		p.Contents = append(p.Contents, Content{Kind: "schedule", Name: cron.Path,
			Detail: map[string]any{"cron": cron.Schedule, "route": cron.Path}, Evidence: ref("vercel.json", line)})
		// The route handler is the job: the file that declares the cron path.
		for relPath, source := range d.in.Sources {
			if at := bytes.Index(source, []byte(`'`+cron.Path+`'`)); at >= 0 || bytes.Contains(source, []byte(`"`+cron.Path+`"`)) {
				if at < 0 {
					at = bytes.Index(source, []byte(`"`+cron.Path+`"`))
				}
				if id := d.fileID(relPath); id != "" {
					p.Edges = append(p.Edges, Edge{FileID: id, Kind: "SCHEDULED_BY", Evidence: ref(relPath, lineAt(source, at))})
				}
			}
		}
	}
	sortProposal(p)
}

func (d *detection) fileID(relPath string) string {
	for _, f := range d.in.Files {
		if f.RelPath == relPath {
			return f.ID
		}
	}
	return ""
}

// matchGlob supports the "**" and "*" patterns platform configs use for
// function entries ("api/**/*.ts").
func matchGlob(pattern, relPath string) bool {
	if !strings.Contains(pattern, "*") {
		return false
	}
	re := regexp.QuoteMeta(pattern)
	re = strings.ReplaceAll(re, `\*\*/`, `(.*/)?`)
	re = strings.ReplaceAll(re, `\*\*`, `.*`)
	re = strings.ReplaceAll(re, `\*`, `[^/]*`)
	ok, _ := regexp.MatchString("^"+re+"$", relPath)
	return ok
}

var workflowCron = regexp.MustCompile(`cron:\s*['"]([^'"]+)['"]`)

func (d *detection) readWorkflows() {
	s, ok := d.in.Registry.Get("github/actions-schedule")
	if !ok {
		return
	}
	var files []string
	for file := range d.in.Config {
		if path.Dir(file) == ".github/workflows" {
			files = append(files, file)
		}
	}
	sort.Strings(files)
	for _, file := range files {
		body := d.in.Config[file]
		if !bytes.Contains(body, []byte("schedule:")) {
			continue
		}
		for _, match := range workflowCron.FindAllSubmatchIndex(body, -1) {
			p := d.proposal(s)
			expr := string(body[match[2]:match[3]])
			p.Contents = append(p.Contents, Content{Kind: "schedule", Name: path.Base(file) + " " + expr,
				Detail: map[string]any{"cron": expr, "workflow": file}, Evidence: ref(file, lineAt(body, match[0]))})
			p.Evidence = append(p.Evidence, Evidence{Signal: "config", Ref: ref(file, lineAt(body, match[0]))})
		}
		// What the scheduled workflow runs: `python -m pkg.module`, `node
		// scripts/x.js`, `go run ./cmd/x`, `npm run <script>` is left alone.
		for _, m := range workflowRun.FindAllSubmatchIndex(body, -1) {
			target := ""
			for g := 2; g+1 < len(m); g += 2 {
				if m[g] >= 0 {
					target = string(body[m[g]:m[g+1]])
					break
				}
			}
			if fileID := d.fileForRunTarget(target); fileID != "" {
				p := d.proposal(s)
				p.Edges = append(p.Edges, Edge{FileID: fileID, Kind: "SCHEDULED_BY",
					Evidence: ref(file, lineAt(body, m[0])) + " (runs " + target + ")"})
			}
		}
	}
}

var workflowRun = regexp.MustCompile(`(?:python3?\s+-m\s+([\w.]+)|(?:python3?|node|tsx|ts-node|bun|deno\s+run)\s+([\w./-]+\.(?:py|js|mjs|ts))|go\s+run\s+(\./[\w./-]+))`)

var scriptExt = map[string]bool{".py": true, ".js": true, ".mjs": true, ".ts": true}

// fileForRunTarget finds the project file a command runs: a dotted Python
// module, a script path, or a Go package folder (its main.go).
func (d *detection) fileForRunTarget(target string) string {
	var suffixes []string
	switch {
	case strings.HasPrefix(target, "./"):
		dir := strings.TrimPrefix(target, "./")
		suffixes = []string{dir + "/main.go"}
	case strings.Contains(target, "/") || scriptExt[path.Ext(target)]:
		suffixes = []string{strings.TrimPrefix(target, "./")}
	default:
		module := strings.ReplaceAll(target, ".", "/")
		suffixes = []string{module + ".py", module + "/__main__.py"}
	}
	best := ""
	for id, f := range d.files {
		for _, suffix := range suffixes {
			if f.RelPath == suffix || strings.HasSuffix(f.RelPath, "/"+suffix) {
				if best == "" || f.RelPath < d.files[best].RelPath {
					best = id
				}
			}
		}
	}
	return best
}

// collectRequirements ties every env name to the role whose registry patterns
// claim it. Among several claimants the one detected from code wins; names no
// role claims are still requirements, just not a node's.
func (d *detection) collectRequirements() {
	for _, name := range d.envNames() {
		req := Requirement{Name: name, Present: d.envPresent[name]}
		if reads := d.envByName[name]; len(reads) > 0 {
			req.Evidence = ref(d.files[reads[0].FileID].RelPath, reads[0].Line)
		} else {
			req.Evidence = d.envDeclared[name]
		}
		type claimant struct {
			p        *Proposal
			strength int
			reader   bool // a file reading the variable is one of the service's own
		}
		readers := map[string]bool{}
		for _, read := range d.envByName[name] {
			readers[read.FileID] = true
		}
		var claimants []claimant
		ids := make([]string, 0, len(d.proposals))
		for id := range d.proposals {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		for _, id := range ids {
			p := d.proposals[id]
			s, ok := d.in.Registry.Get(p.Service)
			if !ok || p.Instance != "" {
				continue
			}
			strength := envMatchStrength(s, name)
			if strength == 0 {
				continue
			}
			c := claimant{p: p, strength: strength}
			for _, e := range p.Edges {
				c.reader = c.reader || readers[e.FileID]
			}
			claimants = append(claimants, c)
		}
		if len(claimants) > 0 {
			sort.SliceStable(claimants, func(i, j int) bool {
				a, b := claimants[i], claimants[j]
				if a.reader != b.reader {
					return a.reader
				}
				if a.strength != b.strength {
					return a.strength > b.strength
				}
				loadedA, loadedB := len(a.p.Edges) > 0, len(b.p.Edges) > 0
				if loadedA != loadedB {
					return loadedA
				}
				return rolePriority(a.p) < rolePriority(b.p)
			})
			req.Service = claimants[0].p.Service
		}
		if req.Service == "" {
			req.Service = d.vendorAPIFor(name)
		}
		d.requirement = append(d.requirement, req)
	}
}

// vendorAPIFor is the External API node a variable belongs to by its vendor's
// name: APOLLO_API_KEY is Apollo's when the code calls api.apollo.io.
func (d *detection) vendorAPIFor(name string) string {
	for key, p := range d.proposals {
		if p.Service == "generic/http-api" && p.Instance != "" &&
			strings.HasPrefix(withoutPublicPrefix(name), strings.ToUpper(p.Instance)+"_") {
			return key
		}
	}
	return ""
}

// rolePriority breaks ties for a shared variable (REDIS_URL serves both the
// cache and a Redis-backed queue): the store it names outranks what runs on it.
func rolePriority(p *Proposal) int {
	switch p.Category {
	case "database", "cache", "storage", "search":
		return 0
	case "queue":
		return 1
	}
	return 2
}
