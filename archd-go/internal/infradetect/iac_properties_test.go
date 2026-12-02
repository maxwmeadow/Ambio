package infradetect

import (
	"reflect"
	"testing"
)

func TestPythonCDKPropertiesStayWithTheirResource(t *testing.T) {
	in := withSources(inputs(
		map[string]string{"stack": "infra/stack.py", "worker": "backend/worker.py"}, nil,
		map[string][]string{"stack": {"aws_cdk"}}, nil,
	), map[string]string{"infra/stack.py": `from aws_cdk import aws_dynamodb as db, aws_s3 as s3, aws_cognito as auth, aws_lambda as functions
TABLE_NAME = "users"
other = db.Table.from_table_name(self, "UsersTable", TABLE_NAME)
orders = db.Table(self, "Orders", table_name="orders",
    partition_key=db.Attribute(name="customerId", type=db.AttributeType.STRING),
    sort_key=db.Attribute(name="placedAt", type=db.AttributeType.NUMBER))
payloads = s3.Bucket(self, "PayloadBucket", versioned=True, enforce_ssl=True,
    encryption=s3.BucketEncryption.S3_MANAGED, block_public_access=s3.BlockPublicAccess.BLOCK_ALL)
reports = s3.Bucket(self, "ReportBucket", bucket_name="demo-reports", versioned=False)
pool = auth.UserPool(self, "Accounts", self_sign_up_enabled=False, sign_in_aliases=auth.SignInAliases(email=True))
worker = functions.Function(self, "ImportOrders", handler="worker.import_orders", runtime=functions.Runtime.PYTHON_3_12)
# s3.Bucket(self, "CommentOnly", versioned=True)
text = 's3.Bucket(self, "TextOnly", versioned=True)'
`})
	result := Analyze(in)
	assertProperty := func(service, kind, name, key string, want any) {
		t.Helper()
		item := requiredContent(t, result, service, kind, name)
		if got := item.Detail[key]; !reflect.DeepEqual(got, want) {
			t.Errorf("%s %s: %v = %v, want %v", service, name, key, got, want)
		}
		if item.Evidence == "" {
			t.Errorf("%s has no evidence", name)
		}
	}
	assertProperty("aws/dynamodb", "table", "users", "resourceSource", "reference")
	assertProperty("aws/dynamodb", "table", "users", "partitionKey", nil)
	assertProperty("aws/dynamodb", "table", "orders", "partitionKey", "customerId (string)")
	assertProperty("aws/dynamodb", "table", "orders", "sortKey", "placedAt (number)")
	assertProperty("aws/s3", "bucket", "PayloadBucket", "versioning", true)
	assertProperty("aws/s3", "bucket", "PayloadBucket", "resourceSource", "construct")
	assertProperty("aws/s3", "bucket", "PayloadBucket", "encryption", "S3_MANAGED")
	assertProperty("aws/s3", "bucket", "PayloadBucket", "blockPublicAccess", true)
	assertProperty("aws/s3", "bucket", "PayloadBucket", "requireTLS", true)
	assertProperty("aws/s3", "bucket", "demo-reports", "versioning", false)
	assertProperty("aws/cognito", "user_pool", "Accounts", "signIn", []string{"email"})
	assertProperty("aws/cognito", "user_pool", "Accounts", "selfSignUp", false)
	assertProperty("aws/lambda", "function", "ImportOrders", "handler", "worker.import_orders")
	assertProperty("aws/lambda", "function", "ImportOrders", "runtime", "PYTHON_3_12")
	s3 := find(result, "aws/s3")
	if content(s3, "bucket", "CommentOnly") || content(s3, "bucket", "TextOnly") {
		t.Errorf("only real bucket calls have properties: %+v", s3.Contents)
	}
}

func TestBedrockModelPreservesDefaultAndOverrideName(t *testing.T) {
	in := withSources(inputs(
		map[string]string{"handler": "handlers/run.py", "settings": "handlers/settings.py"}, [][2]string{{"handler", "settings"}},
		map[string][]string{"handler": {"boto3"}}, nil,
	), map[string]string{
		"handlers/run.py":      "import boto3\nimport settings\nclient = boto3.client('bedrock-runtime')\nclient.converse(modelId=settings.MODEL_ID, messages=[])\n",
		"handlers/settings.py": "import os\nMODEL_ID = os.environ.get('APP_MODEL_ID', 'us.amazon.nova-lite-v1:0')",
	})
	item := requiredContent(t, Analyze(in), "aws/bedrock", "model", "us.amazon.nova-lite-v1:0")
	if item.Detail["overrideEnv"] != "APP_MODEL_ID" || item.Evidence != "handlers/run.py:4" {
		t.Fatalf("default and its evidence: %+v", item)
	}
}

func TestSQLAndPrismaExposeDeclaredFields(t *testing.T) {
	in := withSources(inputs(
		map[string]string{"db": "src/db.ts"}, nil, map[string][]string{"db": {"pg"}},
		map[string]string{
			"db/schema.sql":        "CREATE TABLE orders (id bigint, -- amount can include cents\n amount numeric(10, 2), memo text default 'a,b', PRIMARY KEY (id));",
			"prisma/schema.prisma": "model Account {\n  id Int @id\n  name String?\n  tags String[]\n  @@map(\"accounts\")\n}\n",
		},
	), nil)
	result := Analyze(in)
	table := requiredContent(t, result, "postgresql/postgres", "table", "orders")
	if want := []string{"id", "amount", "memo"}; !reflect.DeepEqual(table.Detail["columns"], want) || table.Evidence != "db/schema.sql:1" {
		t.Errorf("SQL columns and evidence: %+v", table)
	}
	model := requiredContent(t, result, "postgresql/postgres", "table", "account")
	if want := []string{"id Int", "name String?", "tags String[]"}; !reflect.DeepEqual(model.Detail["fields"], want) || model.Detail["model"] != "Account" || model.Detail["mappedTable"] != "accounts" {
		t.Errorf("Prisma fields and model: %+v", model)
	}
}

func requiredContent(t *testing.T, result Result, service, kind, name string) Content {
	t.Helper()
	if p := find(result, service); p != nil {
		for _, item := range p.Contents {
			if item.Kind == kind && item.Name == name {
				return item
			}
		}
	}
	t.Fatalf("no %s %s on %s", kind, name, service)
	return Content{}
}

func TestDynamoUsageResolvesAStackBindingAndSkipsAmbiguousNames(t *testing.T) {
	in := withSources(inputs(
		map[string]string{"stack": "infra/stack.py", "work": "backend/work.py"}, nil,
		map[string][]string{"stack": {"aws_cdk"}, "work": {"boto3"}}, nil,
	), map[string]string{
		"infra/stack.py": `from aws_cdk import aws_dynamodb as ddb, aws_lambda as functions
orders = ddb.Table.from_table_name(self, "Orders", "orders")
audit = ddb.Table.from_table_name(self, "Audit", "audit")
env = {"ORDERS_TABLE": orders.table_name, "DUPLICATE_TABLE": orders.table_name}
functions.Function(self, "Process", handler="work.run", environment=env)
functions.Function(self, "Other", handler="work.run", environment={"DUPLICATE_TABLE": audit.table_name})
`,
		"backend/work.py": `import boto3
import os
ddb = boto3.resource("dynamodb")
orders = ddb.Table(os.environ["ORDERS_TABLE"])
unknown = ddb.Table(os.environ["DUPLICATE_TABLE"])
def run():
    orders.get_item(Key={
        "tenant": tenant_id,
        "orderId": order_id,
    })
    orders.put_item(Item=order)
    # orders.delete_item(Key={"madeUp": id})
    unknown.get_item(Key={"wrongTable": id})
`,
	})
	result := Analyze(in)
	table := requiredContent(t, result, "aws/dynamodb", "table", "orders")
	if got := table.Detail["observedKeyFields"]; !reflect.DeepEqual(got, []string{"orderId", "tenant"}) {
		t.Errorf("literal key fields: %v", got)
	}
	dynamo := find(result, "aws/dynamodb")
	for _, dep := range dynamo.Edges {
		if dep.Item != "" && dep.Item != "orders" {
			t.Errorf("ambiguous name assigned to %q: %+v", dep.Item, dep)
		}
	}
	if !edgeTo(dynamo, "READS", "work") || !edgeTo(dynamo, "WRITES", "work") {
		t.Errorf("read and write not attributed to the handler: %+v", dynamo.Edges)
	}
}
