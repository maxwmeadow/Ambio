package infradetect

import (
	"os"
	"path/filepath"
	"testing"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/hub"
	"ambio.local/archd/internal/indexer"
	"ambio.local/archd/internal/registry"
)

// Cases found running detection on real capstone projects (2026-11-13).

func TestQuarkusExtensionsAndConfigNameTheServices(t *testing.T) {
	result := Analyze(inputs(
		map[string]string{"chat": "llm-manager/src/main/java/Chatbot.java"}, nil,
		map[string][]string{"chat": {"dev.langchain4j.service.MemoryId"}},
		map[string]string{
			"llm-manager/pom.xml": `<dependency><groupId>io.quarkiverse.langchain4j</groupId>
  <artifactId>quarkus-langchain4j-azure-openai</artifactId></dependency>
<dependency><groupId>io.quarkus</groupId><artifactId>quarkus-mongodb-client</artifactId></dependency>`,
			"llm-manager/src/main/resources/application.properties": `quarkus.langchain4j.azure-openai.deployment-name=gpt-5-mini
quarkus.mongodb.connection-string=${MONGO_DB_URL}
%dev.quarkus.redis.hosts=redis://localhost:6379`,
			"api/src/main/resources/application.yml":        "spring:\n  data:\n    mongodb:\n      uri: x\n  kafka:\n    bootstrap-servers: y\n",
			"llm-manager/src/main/docker/Dockerfile.jvm":    "FROM a",
			"llm-manager/src/main/docker/Dockerfile.native": "FROM b",
		},
	))
	for _, id := range []string{"azure/openai", "mongodb/mongodb", "redis/redis", "apache/kafka"} {
		if p := find(result, id); p == nil || p.DeclaredOnly {
			t.Errorf("%s is configured, so used: %+v", id, p)
		}
	}
	if find(result, "generic/llm") != nil {
		t.Errorf("LangChain4j folds into the configured provider")
	}
	declared := false
	for _, r := range result.Requirements {
		declared = declared || r.Name == "MONGO_DB_URL"
	}
	if !declared {
		t.Errorf("a ${MONGO_DB_URL} placeholder declares the variable")
	}
	var containers []*Proposal
	for i := range result.Proposals {
		if result.Proposals[i].Service == "docker/docker" {
			containers = append(containers, &result.Proposals[i])
		}
	}
	if len(containers) != 1 || !content(containers[0], "hosts", "llm-manager") {
		t.Errorf("Quarkus's src/main/docker variants are one container for the module: %+v", containers)
	}
}

func TestJavaMongoCollectionsFromAnnotationsAndConstants(t *testing.T) {
	in := withSources(inputs(
		map[string]string{"entity": "rate/entity/FactorEntity.java", "consts": "rate/MongoConstant.java", "repo": "rate/repository/SessionRepository.java"},
		[][2]string{{"entity", "consts"}},
		map[string][]string{"entity": {"io.quarkus.mongodb.panache.common.MongoEntity"}, "repo": {"com.mongodb.client.model.Filters"}},
		nil,
	), map[string]string{
		"rate/entity/FactorEntity.java":          `@MongoEntity(collection = FACTOR_COLLECTION)` + "\npublic class FactorEntity {}",
		"rate/MongoConstant.java":                `public static final String FACTOR_COLLECTION = "calculationFactor";`,
		"rate/repository/SessionRepository.java": `private static final String COLLECTION = "calculation-session";`,
	})
	mongo := find(Analyze(in), "mongodb/mongodb")
	if mongo == nil || !content(mongo, "collection", "calculationFactor") || !content(mongo, "collection", "calculation-session") {
		t.Errorf("collections from a constant the annotation names and from a repository constant: %+v", mongo)
	}
}

func TestAnAPICalledOverHTTPIsUsedAndAHostingURLIsOnlyEvidence(t *testing.T) {
	in := inputs(map[string]string{"bot": "backend/directline.py", "web": "web/site.ts"}, nil, nil, nil)
	in.URLs = []URLRef{
		{FileID: "bot", URL: "https://directline.botframework.com/v3/directline", Line: 13},
		{FileID: "web", URL: "https://app.example.vercel.app", Line: 2},
	}
	result := Analyze(in)
	bot := find(result, "azure/bot-service")
	if bot == nil || !edgeTo(bot, "USES", "bot") {
		t.Fatalf("httpx to Direct Line uses Bot Service: %+v", bot)
	}
	if vercel := find(result, "vercel/platform"); vercel == nil || len(vercel.Edges) != 0 {
		t.Errorf("a deployed site's URL is evidence for the platform, not a use: %+v", vercel)
	}
}

func TestOnlySourceFilesAreReadForURLs(t *testing.T) {
	dir := t.TempDir()
	readme := filepath.Join(dir, "README.md")
	code := filepath.Join(dir, "client.py")
	_ = os.WriteFile(readme, []byte(`See "https://PROJECT_ID.supabase.co"`), 0o644)
	_ = os.WriteFile(code, []byte("x = 1\nURL = \"https://api.deepgram.com/v1/listen\"\n"), 0o644)
	sqlDB, err := db.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	_ = db.UpsertWorkspace(sqlDB, db.Workspace{ID: "ws", Name: "x"})
	root := db.Root{ID: "root", WorkspaceID: "ws", Path: dir, IsPrimary: true}
	_ = db.UpsertRoot(sqlDB, root)
	if err := indexer.IndexRoot(sqlDB, hub.New(), root, nil); err != nil {
		t.Fatal(err)
	}
	in, err := Load(sqlDB, root, registry.Load(nil))
	if err != nil {
		t.Fatal(err)
	}
	if len(in.URLs) != 1 || in.URLs[0].URL != "https://api.deepgram.com/v1/listen" || in.URLs[0].Line != 2 {
		t.Errorf("the code's URL with its line, not the README's: %+v", in.URLs)
	}
}

func TestACredentialInAConnectionStringNeverReachesEvidence(t *testing.T) {
	if host := urlHost("postgresql://owner:s3cret@ep-x.aws.neon.tech/db?sslmode=require"); host != "ep-x.aws.neon.tech" {
		t.Errorf("host only: %q", host)
	}
}

func TestAnOpenAICompatibleBaseURLInAnImportedModuleNamesTheProvider(t *testing.T) {
	in := withSources(inputs(
		map[string]string{"gen": "app/generation.py", "cfg": "app/llm_config.py"},
		[][2]string{{"gen", "cfg"}},
		map[string][]string{"gen": {"openai"}},
		map[string]string{"requirements.txt": "openai\n"},
	), map[string]string{
		"app/generation.py": "from openai import OpenAI\nfrom .llm_config import GROQ_BASE_URL\nclient = OpenAI(base_url=GROQ_BASE_URL)",
		"app/llm_config.py": `GROQ_BASE_URL = "https://api.groq.com/openai/v1"`,
	})
	in.URLs = []URLRef{{FileID: "cfg", URL: "https://api.groq.com/openai/v1", Line: 1}}
	result := Analyze(in)
	if p := find(result, "groq/api"); p == nil || !edgeTo(p, "USES", "gen") {
		t.Fatalf("generation.py calls Groq through the OpenAI client: %+v", p)
	}
	if p := find(result, "openai/api"); p != nil {
		t.Errorf("openai is loaded, as Groq's client: no OpenAI node, not even declared-only: %+v", p)
	}
}

func TestATransformersModelFromTheHubIsHuggingFaceButLocalMLIsNot(t *testing.T) {
	in := withSources(inputs(
		map[string]string{"local": "train.py", "hub": "medgemma.py"}, nil,
		map[string][]string{"local": {"transformers"}}, nil,
	), map[string]string{
		"train.py":    "from transformers import AutoModel\nmodel = AutoModel.from_pretrained(path)",
		"medgemma.py": `from transformers import AutoProcessor` + "\n" + `p = AutoProcessor.from_pretrained("google/medgemma-4b-it")`,
	})
	if result := Analyze(in); len(result.Proposals) != 0 || len(result.Unresolved) != 0 {
		t.Errorf("a local checkpoint is not the Hub: %+v %+v", result.Proposals, result.Unresolved)
	}
	in.Packages = append(in.Packages, PackageUse{FileID: "hub", Package: "transformers", Line: 1})
	in.Packages[0], in.Packages[1] = in.Packages[1], in.Packages[0]
	result := Analyze(in)
	if p := find(result, "huggingface/api"); p == nil || !edgeTo(p, "USES", "hub") || !edgeTo(p, "USES", "local") {
		t.Errorf("a Hub model id names Hugging Face, and then the project's other transformers file follows: %+v", p)
	}
}

func TestPyprojectAndRequirementsVariantsDeclarePackages(t *testing.T) {
	result := Analyze(inputs(nil, nil, nil, map[string]string{
		"backend/pyproject.toml": `[project]
name = "backend"
dependencies = [
    "channels-redis>=4.3.0",
    "psycopg[binary]>=3.3.5",
]

[tool.poetry.dependencies]
python = "^3.12"
stripe = "^9"
`,
		"ml/requirements-gpu.txt": "-r requirements-base.txt\nanthropic==0.40\n",
	}))
	for _, id := range []string{"redis/redis", "postgresql/postgres", "stripe/api", "anthropic/api"} {
		if p := find(result, id); p == nil || !p.DeclaredOnly {
			t.Errorf("%s is declared: %+v", id, p)
		}
	}
}

func TestDjangoSettingsNameTheDatabaseInUse(t *testing.T) {
	result := Analyze(inputs(nil, nil, nil, map[string]string{"backend/config/settings.py": `
# DATABASES = {
#     'default': {
#         'ENGINE': 'django.db.backends.postgresql',
#     }
# }
DATABASES = {
    'default': {
        'ENGINE': 'django.db.backends.sqlite3',
    }
}
CHANNEL_LAYERS = {"default": {"BACKEND": "channels_redis.core.RedisChannelLayer"}}
`}))
	if find(result, "sqlite/sqlite") == nil || find(result, "redis/redis") == nil {
		t.Errorf("SQLite and the Redis channel layer: %+v", result.Proposals)
	}
	if find(result, "postgresql/postgres") != nil {
		t.Errorf("the commented-out Postgres block does not count")
	}
}

func TestComposeEnvironmentEmulatorsAndBuildContexts(t *testing.T) {
	result := Analyze(inputs(
		map[string]string{"store": "backend/src/Storage.java"}, nil,
		map[string][]string{"store": {"com.google.cloud.storage"}},
		map[string]string{
			"docker-compose.yml": `services:
  gcs:
    image: fsouza/fake-gcs-server:latest
  ml:
    build:
      context: ./ml
    environment:
      HF_TOKEN: ${HF_TOKEN}
  backend:
    build:
      context: ./backend
      dockerfile: src/main/docker/Dockerfile.jvm
    environment:
      - STORAGE_BUCKET_NAME=my-bucket
`,
			"backend/src/main/docker/Dockerfile.jvm":    "FROM eclipse-temurin",
			"backend/src/main/docker/Dockerfile.native": "FROM quay.io/quarkus/ubi",
		},
	))
	if gcs := find(result, "gcp/gcs"); gcs == nil || len(gcs.Implementations) == 0 || gcs.Implementations[0].Kind != "emulator" {
		t.Errorf("fake-gcs-server emulates GCS: %+v", gcs)
	}
	names := map[string]string{}
	for _, r := range result.Requirements {
		names[r.Name] = r.Service
	}
	if _, ok := names["HF_TOKEN"]; !ok {
		t.Errorf("compose declares HF_TOKEN: %+v", names)
	}
	if names["STORAGE_BUCKET_NAME"] != "gcp/gcs" {
		t.Errorf("a _BUCKET_NAME variable belongs to storage: %+v", names)
	}
	var containers []string
	for _, p := range result.Proposals {
		if p.Service == "docker/docker" {
			containers = append(containers, p.Instance)
			if !content(&p, "hosts", "backend") {
				t.Errorf("the Quarkus Dockerfiles build the backend folder: %+v", p.Contents)
			}
		}
	}
	if len(containers) != 1 {
		t.Errorf("Dockerfile variants of one build are one container: %v", containers)
	}
}

func TestSchemaTablesMongooseCollectionsAndNoTestModels(t *testing.T) {
	in := withSources(inputs(
		map[string]string{"model": "backend/models/promotion.js", "llm": "app/gen.py", "test": "tests/test_gen.py"}, nil,
		map[string][]string{"model": {"mongoose"}, "llm": {"anthropic"}, "test": {"anthropic"}},
		map[string]string{"schema.sql": `CREATE TABLE orders(
    code CHAR(2) NOT NULL,
    CONSTRAINT code_format
        CHECK (code ~ '^[A-Z]{2}$'));

CREATE TABLE order_products (
    order_number VARCHAR(128) NOT NULL
    );`},
	), map[string]string{
		"backend/models/promotion.js": `const Promotion = mongoose.model("Promotion", promotionSchema);
const History = mongoose.model("History", historySchema, "promotion_history");`,
		"app/gen.py":        `client.messages.create(model="claude-sonnet-4-5")`,
		"tests/test_gen.py": `client.messages.create(model="fake-structured-model")`,
	})
	in.Packages = append(in.Packages, PackageUse{FileID: "model", Package: "pg", Line: 1})
	result := Analyze(in)
	if pg := find(result, "postgresql/postgres"); pg == nil || !content(pg, "table", "orders") || !content(pg, "table", "order_products") {
		t.Errorf("a CHECK closing on the table's last line does not swallow the next table: %+v", pg)
	}
	if mongo := find(result, "mongodb/mongodb"); mongo == nil || !content(mongo, "collection", "promotions") ||
		!content(mongo, "collection", "promotion_history") {
		t.Errorf("Mongoose collections: %+v", mongo)
	}
	llm := find(result, "anthropic/api")
	if llm == nil || !content(llm, "model", "claude-sonnet-4-5") || content(llm, "model", "fake-structured-model") {
		t.Errorf("the app's model, not the test's fake: %+v", llm)
	}
}

func TestMongooseDefaultCollectionNames(t *testing.T) {
	for model, want := range map[string]string{"Promotion": "promotions", "Category": "categories", "Address": "addresses",
		"Box": "boxes", "Key": "keys", "News": "news"} {
		if got := mongooseCollection(model); got != want {
			t.Errorf("%s: %s, want %s", model, got, want)
		}
	}
}
