package infradetect

import (
	"strings"
	"testing"
)

// withSources lets detection read file text, as Load does from disk.
func withSources(in Inputs, sources map[string]string) Inputs {
	in.ReadSource = func(relPath string) []byte {
		if body, ok := sources[relPath]; ok {
			return []byte(body)
		}
		return nil
	}
	return in
}

func edgeTo(p *Proposal, kind, fileID string) bool {
	for _, e := range p.Edges {
		if e.Kind == kind && e.FileID == fileID {
			return true
		}
	}
	return false
}

func content(p *Proposal, kind, name string) bool {
	for _, c := range p.Contents {
		if c.Kind == kind && c.Name == name {
			return true
		}
	}
	return false
}

func TestAFileReachesEveryServiceItNamesAClientFor(t *testing.T) {
	in := withSources(inputs(
		map[string]string{"answers": "handlers/answers.py"}, nil,
		map[string][]string{"answers": {"boto3"}}, nil,
	), map[string]string{"handlers/answers.py": `import boto3
dynamodb = boto3.resource("dynamodb")
bedrock = boto3.client(
    "bedrock-runtime",
)`})
	result := Analyze(in)
	for _, id := range []string{"aws/dynamodb", "aws/bedrock"} {
		if p := find(result, id); p == nil || !edgeTo(p, "USES", "answers") {
			t.Errorf("answers.py uses %s: %+v", id, p)
		}
	}
	if len(result.Proposals) != 2 || len(result.Unresolved) != 0 {
		t.Errorf("nothing else: %+v %+v", result.Proposals, result.Unresolved)
	}
}

func TestAnUnknownClientIsSaidNotGuessed(t *testing.T) {
	in := withSources(inputs(
		map[string]string{"geo": "geo.py", "who": "whoami.py"}, nil,
		map[string][]string{"geo": {"boto3"}, "who": {"boto3"}}, nil,
	), map[string]string{
		"geo.py":    `import boto3` + "\n" + `client = boto3.client("location")`,
		"whoami.py": `import boto3` + "\n" + `boto3.client("sts").get_caller_identity()`,
	})
	result := Analyze(in)
	if len(result.Proposals) != 0 {
		t.Errorf("neither file reaches a known service: %+v", result.Proposals)
	}
	if len(result.Unresolved) != 1 || len(result.Unresolved[0].Candidates) != 0 ||
		!strings.Contains(result.Unresolved[0].Detail, "location") {
		t.Errorf("the location client is reported once, sts is not infrastructure: %+v", result.Unresolved)
	}
}

func TestASessionPassedAroundSettlesOnTheProjectsOneService(t *testing.T) {
	in := withSources(inputs(
		map[string]string{"store": "store.py", "jobs": "jobs.py"}, nil,
		map[string][]string{"store": {"boto3"}, "jobs": {"boto3"}}, nil,
	), map[string]string{
		"store.py": `import boto3` + "\n" + `s3 = boto3.client("s3")`,
		"jobs.py":  `import boto3` + "\n" + `session = boto3.Session()`,
	})
	result := Analyze(in)
	s3 := find(result, "aws/s3")
	if s3 == nil || !edgeTo(s3, "USES", "jobs") {
		t.Fatalf("jobs.py's session can only be the project's S3: %+v", s3)
	}
	if len(result.Unresolved) != 0 {
		t.Errorf("nothing left: %+v", result.Unresolved)
	}
}

func TestAnUmbrellaSDKCountsOnlyWhenTheFileNamesTheService(t *testing.T) {
	in := withSources(inputs(
		map[string]string{"chat": "chat.py", "azure": "azure_chat.py"}, nil,
		map[string][]string{"chat": {"openai"}, "azure": {"openai"}}, nil,
	), map[string]string{
		"chat.py":       `from openai import OpenAI` + "\n" + `client = OpenAI()`,
		"azure_chat.py": `from openai import AzureOpenAI` + "\n" + `client = AzureOpenAI()`,
	})
	result := Analyze(in)
	if p := find(result, "openai/api"); p == nil || !edgeTo(p, "USES", "chat") || edgeTo(p, "USES", "azure") {
		t.Errorf("plain openai is OpenAI: %+v", p)
	}
	if p := find(result, "azure/openai"); p == nil || !edgeTo(p, "USES", "azure") || edgeTo(p, "USES", "chat") {
		t.Errorf("AzureOpenAI is Azure: %+v", p)
	}
}

func TestPythonCDKDeclaresServicesTablesRoutesAndHandlers(t *testing.T) {
	in := withSources(inputs(
		map[string]string{"stack": "infra/stack.py", "orders": "backend/handlers/orders.py", "users": "backend/handlers/users.py"}, nil,
		map[string][]string{"stack": {"aws_cdk"}}, nil,
	), map[string]string{"infra/stack.py": `from aws_cdk import (
    Stack,
    aws_apigatewayv2 as apigwv2,
    aws_dynamodb as dynamodb,
    aws_lambda as lambda_,
    aws_iam as iam,
)

class Api(Stack):
    def __init__(self):
        orders = dynamodb.Table.from_table_name(self, "OrdersTable", "Orders")
        fn = lambda_.Function(self, "Orders", handler="orders.list_orders", code=lambda_.Code.from_asset(str(DIR)))
        users = lambda_.Function(self, "Users", handler="users.handler", code=lambda_.Code.from_asset(str(DIR)))
        api = apigwv2.HttpApi(self, "Api")
        api.add_routes(path="/orders", integration=x)
`})
	result := Analyze(in)
	lambda := find(result, "aws/lambda")
	if lambda == nil || !edgeTo(lambda, "RUNS_ON", "orders") || !edgeTo(lambda, "RUNS_ON", "users") {
		t.Fatalf("Lambda runs both handlers: %+v", lambda)
	}
	if !content(lambda, "hosts", "backend/handlers") {
		t.Errorf("and frames their folder: %+v", lambda.Contents)
	}
	if ddb := find(result, "aws/dynamodb"); ddb == nil || !content(ddb, "table", "Orders") {
		t.Errorf("the Orders table: %+v", ddb)
	}
	if api := find(result, "aws/api-gateway"); api == nil || !content(api, "route", "/orders") {
		t.Errorf("the /orders route: %+v", api)
	}
	if len(result.Proposals) != 3 {
		t.Errorf("iam is no service: %d proposals", len(result.Proposals))
	}
}

func TestTypeScriptCDKModulesMapThroughTheirNamespace(t *testing.T) {
	in := withSources(inputs(
		map[string]string{"stack": "lib/stack.ts", "worker": "lambda/worker.ts"}, nil,
		map[string][]string{"stack": {"aws-cdk-lib"}}, nil,
	), map[string]string{"lib/stack.ts": `import * as sqs from 'aws-cdk-lib/aws-sqs';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
new sqs.Queue(this, 'Jobs', { queueName: 'jobs' });
new NodejsFunction(this, 'Worker', { entry: path.join(__dirname, '../lambda/worker.ts') });
`})
	result := Analyze(in)
	if p := find(result, "aws/sqs"); p == nil || !content(p, "topic", "jobs") {
		t.Errorf("SQS with its queue: %+v", p)
	}
	if p := find(result, "aws/lambda"); p == nil || !edgeTo(p, "RUNS_ON", "worker") {
		t.Errorf("aws-lambda-nodejs is Lambda, running its entry: %+v", p)
	}
	if find(result, "aws/s3") == nil {
		t.Errorf("aws-s3-deployment is S3")
	}
}

func TestSAMTemplateDeclaresFunctionsAndTheirTriggers(t *testing.T) {
	result := Analyze(inputs(
		map[string]string{"app": "hello_world/app.py"}, nil, nil,
		map[string]string{"template.yaml": `AWSTemplateFormatVersion: '2010-09-09'
Transform: AWS::Serverless-2016-10-31
Resources:
  HelloFunction:
    Type: AWS::Serverless::Function
    Properties:
      CodeUri: hello_world/
      Handler: app.lambda_handler
      Events:
        Hello:
          Type: Api
          Properties:
            Path: /hello
            Method: get
        Nightly:
          Type: Schedule
          Properties:
            Schedule: cron(0 3 * * ? *)
  Orders:
    Type: AWS::DynamoDB::Table
    Properties:
      TableName: orders
`},
	))
	lambda := find(result, "aws/lambda")
	if lambda == nil || !edgeTo(lambda, "RUNS_ON", "app") {
		t.Fatalf("Lambda runs app.py through CodeUri: %+v", lambda)
	}
	if find(result, "aws/api-gateway") == nil {
		t.Errorf("an Api event is API Gateway")
	}
	scheduler := find(result, "aws/eventbridge-scheduler")
	if scheduler == nil || !content(scheduler, "schedule", "cron(0 3 * * ? *)") || !edgeTo(scheduler, "SCHEDULED_BY", "app") {
		t.Errorf("the nightly schedule runs app.py: %+v", scheduler)
	}
	if ddb := find(result, "aws/dynamodb"); ddb == nil || !content(ddb, "table", "orders") {
		t.Errorf("the orders table: %+v", ddb)
	}
}

func TestServerlessFrameworkFunctionsEventsAndOfflinePlugins(t *testing.T) {
	result := Analyze(inputs(
		map[string]string{"users": "api/src/users.ts"}, nil, nil,
		map[string]string{"api/serverless.yml": `service: api
provider:
  name: aws
  runtime: nodejs20.x
plugins:
  - serverless-offline
functions:
  listUsers:
    handler: src/users.list
    events:
      - httpApi:
          path: /users
          method: get
  cleanup:
    handler: src/users.cleanup
    events:
      - schedule: rate(1 day)
`},
	))
	lambda := find(result, "aws/lambda")
	if lambda == nil || !edgeTo(lambda, "RUNS_ON", "users") {
		t.Fatalf("handlers resolve from the serverless.yml folder: %+v", lambda)
	}
	if len(lambda.Implementations) == 0 || lambda.Implementations[0].Kind != "emulator" {
		t.Errorf("serverless-offline emulates Lambda locally: %+v", lambda.Implementations)
	}
	if api := find(result, "aws/api-gateway"); api == nil || !content(api, "route", "/users") {
		t.Errorf("the /users route: %+v", api)
	}
	if s := find(result, "aws/eventbridge-scheduler"); s == nil || !content(s, "schedule", "rate(1 day)") {
		t.Errorf("the daily schedule: %+v", s)
	}
}

func TestTerraformResourcesDataSourcesAndModules(t *testing.T) {
	result := Analyze(inputs(
		map[string]string{"handler": "src/handler.js"}, nil, nil,
		map[string]string{"infra/main.tf": `resource "aws_s3_bucket" "uploads" {
  bucket = "acme-uploads"
}

resource "aws_lambda_function" "api" {
  function_name = "api"
  handler       = "src/handler.main"
}

data "aws_sqs_queue" "jobs" {
  name = "jobs"
}

module "db" {
  source = "terraform-aws-modules/rds/aws"
}

resource "google_cloud_run_v2_service" "web" {
  name = "web"
}

resource "aws_iam_role" "lambda" {}
`},
	))
	for _, id := range []string{"aws/s3", "aws/lambda", "aws/sqs", "aws/rds", "gcp/cloud-run"} {
		if find(result, id) == nil {
			t.Errorf("%s is declared", id)
		}
	}
	if s3 := find(result, "aws/s3"); s3 != nil && !content(s3, "bucket", "acme-uploads") {
		t.Errorf("the bucket name: %+v", s3.Contents)
	}
	if lambda := find(result, "aws/lambda"); lambda != nil && !edgeTo(lambda, "RUNS_ON", "handler") {
		t.Errorf("the handler file: %+v", lambda.Edges)
	}
	if len(result.Proposals) != 5 {
		t.Errorf("an IAM role is no service: %d proposals", len(result.Proposals))
	}
}

func TestBicepAndKubernetesAndHelm(t *testing.T) {
	result := Analyze(inputs(nil, nil, nil, map[string]string{
		"infra/main.bicep": `resource cache 'Microsoft.Cache/redis@2023-08-01' = {
  name: 'cache'
}
resource site 'Microsoft.Web/sites@2022-09-01' = {}`,
		"k8s/worker.yaml": `apiVersion: apps/v1
kind: Deployment
metadata:
  name: worker
spec:
  template:
    spec:
      containers:
        - name: worker
          image: ghcr.io/acme/worker:1.2
---
apiVersion: batch/v1
kind: CronJob
metadata:
  name: nightly-report
spec:
  schedule: "0 2 * * *"
  jobTemplate:
    spec:
      template:
        spec:
          containers:
            - image: redis:7`,
		"charts/app/Chart.yaml": `apiVersion: v2
name: app
dependencies:
  - name: postgresql
    repository: https://charts.bitnami.com/bitnami`,
	}))
	for _, id := range []string{"azure/cache-redis", "azure/app-service", "kubernetes/kubernetes", "redis/redis", "postgresql/postgres"} {
		if find(result, id) == nil {
			t.Errorf("%s is declared", id)
		}
	}
	if k := find(result, "kubernetes/kubernetes"); k != nil && !content(k, "schedule", "nightly-report") {
		t.Errorf("the CronJob schedule: %+v", k.Contents)
	}
}

func TestWranglerFirebaseAndDeploySteps(t *testing.T) {
	result := Analyze(inputs(
		map[string]string{"worker": "worker/src/index.ts"}, nil, nil,
		map[string]string{
			"worker/wrangler.toml": `name = "api"
main = "src/index.ts"

[[d1_databases]]
binding = "DB"
database_name = "app-db"

[[r2_buckets]]
binding = "FILES"
bucket_name = "files"

[triggers]
crons = ["*/5 * * * *"]`,
			"firebase.json": `{"hosting": {"public": "dist"}, "functions": {"source": "functions"}, "emulators": {"auth": {"port": 9099}, "functions": {"port": 5001}}}`,
			".github/workflows/deploy.yml": `jobs:
  deploy:
    steps:
      - run: gcloud run deploy web --source .`,
		},
	))
	workers := find(result, "cloudflare/workers")
	if workers == nil || !edgeTo(workers, "RUNS_ON", "worker") || !content(workers, "schedule", "*/5 * * * *") {
		t.Fatalf("Workers runs index.ts on a cron: %+v", workers)
	}
	if r2 := find(result, "cloudflare/r2"); r2 == nil || !content(r2, "bucket", "files") {
		t.Errorf("the R2 binding: %+v", r2)
	}
	if find(result, "cloudflare/d1") == nil {
		t.Errorf("the D1 binding")
	}
	fns := find(result, "gcp/cloud-functions")
	if fns == nil || !content(fns, "hosts", "functions") || len(fns.Implementations) == 0 {
		t.Errorf("Firebase functions, hosted folder and emulator: %+v", fns)
	}
	if auth := find(result, "firebase/auth"); auth == nil || len(auth.Implementations) == 0 {
		t.Errorf("the auth emulator: %+v", auth)
	}
	if find(result, "firebase/hosting") == nil || find(result, "gcp/cloud-run") == nil {
		t.Errorf("hosting and the Cloud Run deploy step")
	}
}

func TestFrontendPrefixesAndResourceSuffixesClaimVariables(t *testing.T) {
	in := withSources(inputs(
		map[string]string{"auth": "src/auth.js", "db": "handlers/db.py"}, nil,
		map[string][]string{"auth": {"amazon-cognito-identity-js"}, "db": {"boto3"}}, nil,
	), map[string]string{"handlers/db.py": `import boto3` + "\n" + `boto3.resource("dynamodb")`})
	in.EnvReads = []EnvRead{{FileID: "auth", Name: "VITE_COGNITO_USER_POOL_ID", Line: 1}, {FileID: "db", Name: "ORDERS_TABLE", Line: 2}}
	result := Analyze(in)
	owners := map[string]string{}
	for _, r := range result.Requirements {
		owners[r.Name] = r.Service
	}
	if owners["VITE_COGNITO_USER_POOL_ID"] != "aws/cognito" || owners["ORDERS_TABLE"] != "aws/dynamodb" {
		t.Errorf("owners: %+v", owners)
	}
}
