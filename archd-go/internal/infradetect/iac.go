package infradetect

import (
	"bufio"
	"bytes"
	"encoding/json"
	"path"
	"regexp"
	"sort"
	"strings"

	"ambio.local/archd/internal/registry"
)

// readIaC proposes what infrastructure-as-code declares: AWS CDK in any
// language, CloudFormation and SAM templates, Terraform, the Serverless
// Framework, Kubernetes manifests and Helm charts, wrangler, firebase.json,
// Bicep and ARM templates, the platform files that name what they run, and
// the deploy commands CI runs. Resource types map to services through the
// registry's Detect.Resources; CDK modules map through the CloudFormation
// namespace they wrap (aws_dynamodb is AWS::DynamoDB::).
//
// Declared infrastructure is strong evidence, so it runs before package
// matching: a boto3 file that names no client settles on the project's one
// declared AWS service.
func (d *detection) readIaC() {
	d.readCDK()
	d.readCloudFormation()
	d.readServerless()
	d.readTerraform()
	d.readBicep()
	d.readKubernetes()
	d.readSecretStores()
	d.readWrangler()
	d.readFirebase()
	d.readPlatformFiles()
	d.readDeploySteps()
}

// resourceIndex maps IaC resource types to registry services.
type resourceIndex struct {
	prefixes []resourcePrefix // longest first
	cdk      []resourcePrefix // CloudFormation namespaces in clientKey form, longest first
}

type resourcePrefix struct {
	prefix  string
	service registry.Service
}

func (d *detection) resources() *resourceIndex {
	if d.resourceIdx != nil {
		return d.resourceIdx
	}
	idx := &resourceIndex{}
	for _, s := range d.in.Registry.All() {
		if s.Detect == nil {
			continue
		}
		for _, r := range s.Detect.Resources {
			idx.prefixes = append(idx.prefixes, resourcePrefix{r, s})
			// A whole namespace ("AWS::DynamoDB::") is what a CDK module wraps;
			// a single type ("AWS::EC2::Instance") is not: aws_ec2 is mostly VPCs.
			if strings.HasPrefix(r, "AWS::") && strings.HasSuffix(r, "::") && strings.Count(r, "::") == 2 {
				ns := clientKey(strings.TrimSuffix(strings.TrimPrefix(r, "AWS::"), "::"))
				if ns != "serverless" {
					idx.cdk = append(idx.cdk, resourcePrefix{ns, s})
				}
			}
		}
	}
	longestFirst := func(list []resourcePrefix) {
		sort.SliceStable(list, func(i, j int) bool {
			if len(list[i].prefix) != len(list[j].prefix) {
				return len(list[i].prefix) > len(list[j].prefix)
			}
			return list[i].prefix < list[j].prefix
		})
	}
	longestFirst(idx.prefixes)
	longestFirst(idx.cdk)
	d.resourceIdx = idx
	return idx
}

// service is the registry service a resource type declares.
func (idx *resourceIndex) service(typ string) (registry.Service, bool) {
	for _, p := range idx.prefixes {
		if strings.HasPrefix(typ, p.prefix) {
			return p.service, true
		}
	}
	return registry.Service{}, false
}

// cdkService is the service a CDK module wraps: aws_lambda_nodejs is Lambda,
// aws_apigatewayv2_integrations is API Gateway, awss3deployment is S3.
func (idx *resourceIndex) cdkService(module string) (registry.Service, bool) {
	key := clientKey(module)
	for _, p := range idx.cdk {
		if strings.HasPrefix(key, p.prefix) {
			return p.service, true
		}
	}
	return registry.Service{}, false
}

// terraformModule is the service a registry module wraps:
// terraform-aws-modules/s3-bucket/aws is S3.
func (idx *resourceIndex) terraformModule(provider, name string) (registry.Service, bool) {
	key := clientKey(provider + "_" + name)
	best, bestLen := registry.Service{}, 0
	for _, p := range idx.prefixes {
		if !strings.HasPrefix(p.prefix, provider+"_") {
			continue
		}
		pk := clientKey(p.prefix)
		if len(pk) > len(clientKey(provider)) && strings.HasPrefix(key, pk) && len(pk) > bestLen {
			best, bestLen = p.service, len(pk)
		}
	}
	return best, bestLen > 0
}

// declare proposes a service from a declaration. One file says it once.
func (d *detection) declare(s registry.Service, file string, line int, detail string) *Proposal {
	p := d.proposal(s)
	key := s.ID + "|" + file
	if d.declared == nil {
		d.declared = map[string]bool{}
	}
	if !d.declared[key] {
		d.declared[key] = true
		p.Evidence = append(p.Evidence, Evidence{Signal: "config", Ref: ref(file, line), Detail: detail})
	}
	return p
}

func (d *detection) declareID(id, file string, line int, detail string) *Proposal {
	s, ok := d.in.Registry.Get(id)
	if !ok {
		return nil
	}
	return d.declare(s, file, line, detail)
}

// addContent records a named item (a table, a route) once per node.
func addContent(p *Proposal, kind, name string, detail map[string]any, evidence string) {
	if p == nil || name == "" {
		return
	}
	for _, c := range p.Contents {
		if c.Kind == kind && c.Name == name {
			return
		}
	}
	p.Contents = append(p.Contents, Content{Kind: kind, Name: name, Detail: detail, Evidence: evidence})
}

// runsOn records that a host runs a file: a function's handler.
func (d *detection) runsOn(p *Proposal, fileID, evidence string) {
	if p == nil || fileID == "" {
		return
	}
	p.Edges = append(p.Edges, Edge{FileID: fileID, Kind: "RUNS_ON", Evidence: evidence})
}

// hostFolder records the folder holding every file a host runs, so the canvas
// frames it (docs/INFRA.md "Canvas placement"). Files spread across the
// project frame nothing.
func (d *detection) hostFolder(p *Proposal, config string) {
	if p == nil {
		return
	}
	var dirs []string
	for _, e := range p.Edges {
		if e.Kind == "RUNS_ON" {
			if f, ok := d.files[e.FileID]; ok {
				dirs = append(dirs, path.Dir(f.RelPath))
			}
		}
	}
	if len(dirs) == 0 {
		return
	}
	common := dirs[0]
	for _, dir := range dirs[1:] {
		for common != "." && dir != common && !strings.HasPrefix(dir, common+"/") {
			common = path.Dir(common)
		}
	}
	if common == "." {
		return
	}
	for _, c := range p.Contents {
		if c.Kind == "hosts" && c.Detail["dir"] == common {
			return
		}
	}
	p.Contents = append(p.Contents, Content{Kind: "hosts", Name: folderLabel(common),
		Detail: map[string]any{"dir": common, "config": config}, Evidence: config})
}

var sourceExt = map[string]bool{".py": true, ".js": true, ".mjs": true, ".cjs": true, ".ts": true, ".mts": true,
	".go": true, ".rb": true, ".java": true, ".cs": true, ".php": true, ".rs": true, ".kt": true}

// uiComponentExt are UI component files: a component tree is never a
// stand-in for infrastructure.
var uiComponentExt = map[string]bool{".jsx": true, ".tsx": true, ".vue": true, ".svelte": true}

// webSourceExt are other source files whose URL literals are calls.
var webSourceExt = map[string]bool{".jsx": true, ".tsx": true, ".vue": true, ".svelte": true, ".swift": true,
	".dart": true, ".scala": true, ".groovy": true, ".ex": true, ".exs": true, ".cts": true}

// fileForHandler finds the source file a function handler names. A handler is
// a module and a function ("handlers/orders.create", Python's
// "pkg.orders.create") or a file path ("src/orders.ts"); bases are folders it
// may be relative to (SAM's CodeUri, the config's folder). A module many files
// could be ("index") resolves only through a base.
func (d *detection) fileForHandler(handler string, bases ...string) string {
	handler = strings.TrimPrefix(strings.TrimSpace(handler), "./")
	if handler == "" || strings.Contains(handler, "::") || strings.Contains(handler, "$") {
		return ""
	}
	module := handler
	if ext := path.Ext(handler); sourceExt[ext] {
		module = strings.TrimSuffix(handler, ext)
	} else if dot := strings.LastIndex(handler, "."); dot > 0 {
		module = handler[:dot]
		if !strings.Contains(module, "/") {
			module = strings.ReplaceAll(module, ".", "/")
		}
	}
	module = path.Clean(module)
	var exact, suffix []string
	for id, f := range d.files {
		ext := path.Ext(f.RelPath)
		if !sourceExt[ext] {
			continue
		}
		bare := strings.TrimSuffix(f.RelPath, ext)
		matched := false
		for _, base := range bases {
			if base != "" && bare == path.Join(base, module) {
				exact = append(exact, id)
				matched = true
				break
			}
		}
		if !matched && (bare == module || strings.HasSuffix(bare, "/"+module)) {
			suffix = append(suffix, id)
		}
	}
	if len(exact) == 1 {
		return exact[0]
	}
	if len(exact) == 0 && len(suffix) == 1 {
		return suffix[0]
	}
	return ""
}

// isTestFile is a test by the usual conventions: a tests folder, test_x.py,
// x_test.go, x.test.ts, x.spec.ts, XTest.java.
func isTestFile(relPath string) bool {
	for _, part := range strings.Split(path.Dir(relPath), "/") {
		switch strings.ToLower(part) {
		case "test", "tests", "__tests__", "spec", "specs", "e2e":
			return true
		}
	}
	name := path.Base(relPath)
	bare := strings.TrimSuffix(name, path.Ext(name))
	return strings.HasPrefix(name, "test_") || strings.HasSuffix(bare, "_test") || strings.HasSuffix(bare, ".test") ||
		strings.HasSuffix(bare, ".spec") || strings.HasSuffix(bare, "Test") || strings.HasSuffix(bare, "Tests")
}

// literal reports whether a config value is a plain name rather than a
// reference, an intrinsic function or an interpolation.
func literal(value string) bool {
	return value != "" && !strings.ContainsAny(value, "${}!*") && !strings.HasPrefix(value, "Ref") &&
		!strings.HasPrefix(value, "Fn::")
}

// ---- AWS CDK ----

var (
	cdkPackages = map[string][]string{
		"py": {"aws_cdk"}, "js": {"aws-cdk-lib"}, "go": {"github.com/aws/aws-cdk-go/awscdk"},
		"java": {"software.amazon.awscdk"}, "cs": {"Amazon.CDK"},
	}
	cdkModule = []*regexp.Regexp{
		regexp.MustCompile(`\baws[_-]([a-z0-9]+(?:[_-][a-z0-9]+)*)`), // Python, TypeScript: aws_dynamodb, aws-cdk-lib/aws-s3
		regexp.MustCompile(`@aws-cdk/aws-([a-z0-9-]+)`),              // CDK v1
		regexp.MustCompile(`awscdk\.services\.([a-z0-9]+)`),          // Java
		regexp.MustCompile(`awscdk/v2/aws([a-z0-9]+)`),               // Go
		regexp.MustCompile(`Amazon\.CDK\.AWS\.([A-Za-z0-9]+)`),       // C#
	}
	cdkHandler   = regexp.MustCompile(`\bhandler\s*[=:]\s*["']([\w./-]+\.[\w]+)["']`)
	cdkEntry     = regexp.MustCompile(`\bentry\s*[=:]\s*(?:path\.(?:join|resolve)\([^"')]*)?["']([\w./-]+\.(?:ts|js|mjs|py|go))["']`)
	cdkAssetDir  = regexp.MustCompile(`(?:from_asset|fromAsset)\(\s*(?:path\.(?:join|resolve)\(\s*__dirname\s*,\s*)?["']([\w./-]+)["']`)
	cdkRoutePath = regexp.MustCompile(`(?:add_routes|addRoutes)\(\s*\{?\s*path\s*[=:]\s*["']([^"']+)["']`)
	cdkNames     = []struct {
		re      *regexp.Regexp
		service string
		kind    string
	}{
		{regexp.MustCompile(`\b(?:table_name|tableName)\s*[=:]\s*["']([\w.-]+)["']`), "aws/dynamodb", "table"},
		{regexp.MustCompile(`(?:from_table_name|fromTableName)\(\s*(?:self|this)\s*,\s*["'][^"']*["']\s*,\s*["']([\w.-]+)["']`), "aws/dynamodb", "table"},
		{regexp.MustCompile(`\b(?:bucket_name|bucketName)\s*[=:]\s*["']([\w.-]+)["']`), "aws/s3", "bucket"},
		{regexp.MustCompile(`(?:from_bucket_name|fromBucketName)\(\s*(?:self|this)\s*,\s*["'][^"']*["']\s*,\s*["']([\w.-]+)["']`), "aws/s3", "bucket"},
		{regexp.MustCompile(`\b(?:queue_name|queueName)\s*[=:]\s*["']([\w.-]+)["']`), "aws/sqs", "topic"},
		{regexp.MustCompile(`\b(?:topic_name|topicName)\s*[=:]\s*["']([\w.-]+)["']`), "aws/sns", "topic"},
		{regexp.MustCompile(`\b(?:function_name|functionName)\s*[=:]\s*["']([\w.-]+)["']`), "aws/lambda", "function"},
	}
)

// readCDK reads every file that loads the CDK: the constructs it imports name
// the services, handler strings name the files Lambda runs.
func (d *detection) readCDK() {
	if d.in.ReadSource == nil {
		return
	}
	idx := d.resources()
	seen := map[string]bool{}
	var files []File
	for _, use := range d.in.Packages {
		f, ok := d.files[use.FileID]
		if !ok || seen[f.ID] {
			continue
		}
		family := languageFamily(f.Language)
		list := cdkPackages[family]
		if packageListed(list, family, use.Package) || (family == "js" && strings.HasPrefix(use.Package, "@aws-cdk/")) ||
			(family == "go" && strings.HasPrefix(use.Package, "github.com/aws/aws-cdk-go/awscdk")) {
			seen[f.ID] = true
			files = append(files, f)
		}
	}
	sort.Slice(files, func(i, j int) bool { return files[i].RelPath < files[j].RelPath })
	var lambda *Proposal
	var lambdaConfig string
	for _, f := range files {
		source := d.in.ReadSource(f.RelPath)
		if source == nil {
			continue
		}
		declared := map[string]*Proposal{}
		for _, re := range cdkModule {
			for _, m := range re.FindAllSubmatchIndex(source, -1) {
				module := string(source[m[2]:m[3]])
				if module == "cdk" || strings.HasPrefix(module, "cdk-") || strings.HasPrefix(module, "cdk_") {
					continue
				}
				s, ok := idx.cdkService(module)
				if !ok || declared[s.ID] != nil {
					continue
				}
				declared[s.ID] = d.declare(s, f.RelPath, lineAt(source, m[0]), "CDK "+module)
			}
		}
		if languageFamily(f.Language) == "py" {
			d.readPythonCDKProperties(f.RelPath, source, declared)
		}
		for _, name := range cdkNames {
			p := declared[name.service]
			if p == nil {
				continue
			}
			for _, m := range name.re.FindAllSubmatchIndex(source, -1) {
				value := string(source[m[2]:m[3]])
				addContent(p, name.kind, value, nil, ref(f.RelPath, lineAt(source, m[0])))
			}
		}
		if p := declared["aws/api-gateway"]; p != nil {
			for _, m := range cdkRoutePath.FindAllSubmatchIndex(source, -1) {
				addContent(p, "route", string(source[m[2]:m[3]]), nil, ref(f.RelPath, lineAt(source, m[0])))
			}
		}
		if p := declared["aws/lambda"]; p != nil {
			lambda, lambdaConfig = p, f.RelPath
			var bases []string
			for _, m := range cdkAssetDir.FindAllSubmatch(source, -1) {
				bases = append(bases, path.Join(path.Dir(f.RelPath), string(m[1])), path.Clean(string(m[1])))
			}
			for _, re := range []*regexp.Regexp{cdkHandler, cdkEntry} {
				for _, m := range re.FindAllSubmatchIndex(source, -1) {
					target := string(source[m[2]:m[3]])
					if re == cdkEntry {
						bases := []string{path.Dir(f.RelPath), "."}
						if id := d.fileForHandler(target, bases...); id != "" {
							d.runsOn(p, id, ref(f.RelPath, lineAt(source, m[0])))
						}
						continue
					}
					if id := d.fileForHandler(target, bases...); id != "" {
						d.runsOn(p, id, ref(f.RelPath, lineAt(source, m[0])))
					}
				}
			}
		}
	}
	d.hostFolder(lambda, lambdaConfig)
}

// ---- CloudFormation and SAM ----

var (
	cfnTypeYAML = regexp.MustCompile(`^(\s*)Type:\s*["']?(AWS::[A-Za-z0-9]+::[A-Za-z0-9]+)`)
	cfnTypeJSON = regexp.MustCompile(`"Type"\s*:\s*"(AWS::[A-Za-z0-9]+::[A-Za-z0-9]+)"`)
	cfnProperty = regexp.MustCompile(`^\s*(Handler|CodeUri|FunctionName|TableName|QueueName|TopicName|BucketName|RouteKey|Path):\s*["']?([^\s"'#]+)`)
	cfnEvent    = regexp.MustCompile(`^\s*Type:\s*["']?(Schedule|ScheduleV2|Api|HttpApi|SQS|SNS|DynamoDB|Kinesis|S3|EventBridgeRule|CloudWatchEvent|Cognito)["']?\s*$`)
	cfnSchedule = regexp.MustCompile(`(?:Schedule|ScheduleExpression):\s*["']?((?:cron|rate)\([^)]*\))`)
	samEvents   = map[string]string{
		"Api": "aws/api-gateway", "HttpApi": "aws/api-gateway", "SQS": "aws/sqs", "SNS": "aws/sns",
		"DynamoDB": "aws/dynamodb", "Kinesis": "aws/kinesis", "S3": "aws/s3", "EventBridgeRule": "aws/eventbridge",
		"CloudWatchEvent": "aws/eventbridge", "Cognito": "aws/cognito",
		"Schedule": "aws/eventbridge-scheduler", "ScheduleV2": "aws/eventbridge-scheduler",
	}
	cfnNameKind = map[string]string{"TableName": "table", "QueueName": "topic", "TopicName": "topic", "BucketName": "bucket", "FunctionName": "function"}
)

// isTemplateName says whether a YAML or JSON file may be a CloudFormation
// template worth opening: SAM's template.yaml, *.template.json, anything in
// a cloudformation folder. Contents decide.
func isTemplateName(relPath string) bool {
	name := strings.ToLower(path.Base(relPath))
	ext := path.Ext(name)
	if ext != ".yaml" && ext != ".yml" && ext != ".json" {
		return false
	}
	return strings.Contains(name, "template") || strings.Contains(name, "cloudformation") || strings.Contains(name, "stack") ||
		strings.Contains(relPath, "cloudformation/") || strings.Contains(relPath, "cfn/")
}

func isCloudFormation(body []byte) bool {
	return bytes.Contains(body, []byte("AWSTemplateFormatVersion")) || bytes.Contains(body, []byte("AWS::Serverless")) ||
		(bytes.Contains(body, []byte("Resources")) && bytes.Contains(body, []byte("AWS::")))
}

func (d *detection) readCloudFormation() {
	var files []string
	for file := range d.in.Config {
		if isTemplateName(file) && isCloudFormation(d.in.Config[file]) {
			files = append(files, file)
		}
	}
	sort.Strings(files)
	for _, file := range files {
		d.readTemplate(file, d.in.Config[file])
	}
}

// cfnResource is one resource of a YAML template: its type and the lines of
// its block.
type cfnResource struct {
	typ   string
	line  int
	block []string
}

func yamlIndent(line string) int { return len(line) - len(strings.TrimLeft(line, " ")) }

// cfnResources splits a YAML template into resources by indentation: a Type
// line belongs to the key above it with less indentation.
func cfnResources(body []byte) []cfnResource {
	lines := strings.Split(strings.ReplaceAll(string(body), "\r\n", "\n"), "\n")
	var out []cfnResource
	for i, l := range lines {
		m := cfnTypeYAML.FindStringSubmatch(l)
		if m == nil {
			continue
		}
		typeIndent := len(m[1])
		start := i
		for j := i - 1; j >= 0; j-- {
			t := strings.TrimSpace(lines[j])
			if t == "" || strings.HasPrefix(t, "#") {
				continue
			}
			if yamlIndent(lines[j]) < typeIndent && strings.HasSuffix(t, ":") {
				start = j
				break
			}
		}
		end := len(lines)
		for k := start + 1; k < len(lines); k++ {
			t := strings.TrimSpace(lines[k])
			if t != "" && !strings.HasPrefix(t, "#") && yamlIndent(lines[k]) <= yamlIndent(lines[start]) && k > i {
				end = k
				break
			}
		}
		out = append(out, cfnResource{typ: m[2], line: i + 1, block: lines[start:end]})
	}
	return out
}

func (d *detection) readTemplate(file string, body []byte) {
	idx := d.resources()
	base := path.Dir(file)
	if strings.HasSuffix(file, ".json") {
		for _, m := range cfnTypeJSON.FindAllSubmatchIndex(body, -1) {
			typ := string(body[m[2]:m[3]])
			if s, ok := idx.service(typ); ok {
				d.declare(s, file, lineAt(body, m[0]), typ)
			}
		}
		return
	}
	globalCodeURI := ""
	if m := regexp.MustCompile(`(?m)^Globals:\s*$[\s\S]*?^\s+CodeUri:\s*["']?([^\s"'#]+)`).FindSubmatch(body); m != nil {
		globalCodeURI = string(m[1])
	}
	var hosts []*Proposal
	for _, r := range cfnResources(body) {
		s, ok := idx.service(r.typ)
		if !ok {
			continue
		}
		p := d.declare(s, file, r.line, r.typ)
		props := map[string]string{}
		for _, l := range r.block {
			if m := cfnProperty.FindStringSubmatch(l); m != nil && literal(m[2]) {
				if _, set := props[m[1]]; !set {
					props[m[1]] = m[2]
				}
			}
		}
		for prop, kind := range cfnNameKind {
			if value := props[prop]; value != "" && (kind != "function" || s.ID == "aws/lambda") {
				addContent(p, kind, value, nil, ref(file, r.line))
			}
		}
		if s.ID == "aws/api-gateway" && props["RouteKey"] != "" {
			addContent(p, "route", props["RouteKey"], nil, ref(file, r.line))
		}
		if s.ID != "aws/lambda" {
			continue
		}
		codeURI := props["CodeUri"]
		if codeURI == "" {
			codeURI = globalCodeURI
		}
		handlerFile := ""
		if handler := props["Handler"]; handler != "" {
			handlerFile = d.fileForHandler(handler, path.Join(base, codeURI), codeURI)
			d.runsOn(p, handlerFile, ref(file, r.line))
			hosts = append(hosts, p)
		}
		// What triggers the function: SAM events.
		for i, l := range r.block {
			m := cfnEvent.FindStringSubmatch(l)
			if m == nil {
				continue
			}
			target := d.declareID(samEvents[m[1]], file, r.line, "SAM "+m[1]+" event")
			if target == nil || (m[1] != "Schedule" && m[1] != "ScheduleV2") {
				continue
			}
			for _, next := range r.block[i:min(i+6, len(r.block))] {
				if sm := cfnSchedule.FindStringSubmatch(next); sm != nil {
					addContent(target, "schedule", sm[1], map[string]any{"cron": sm[1]}, ref(file, r.line))
					if handlerFile != "" {
						target.Edges = append(target.Edges, Edge{FileID: handlerFile, Kind: "SCHEDULED_BY", Evidence: ref(file, r.line)})
					}
					break
				}
			}
		}
	}
	for _, p := range hosts {
		d.hostFolder(p, file)
	}
}

// ---- Serverless Framework ----

var (
	slsProvider = regexp.MustCompile(`(?m)^provider:\s*\n(?:\s+.*\n)*?\s+name:\s*["']?(\w+)`)
	slsHandler  = regexp.MustCompile(`^\s+handler:\s*["']?([^\s"'#]+)`)
	slsEvent    = regexp.MustCompile(`^\s+-\s*(http|httpApi|websocket|schedule|sqs|sns|s3|stream|eventBridge|cognitoUserPool|kafka)\b`)
	slsRate     = regexp.MustCompile(`((?:cron|rate)\([^)]*\))`)
	slsEvents   = map[string]string{
		"http": "aws/api-gateway", "httpApi": "aws/api-gateway", "websocket": "aws/api-gateway",
		"schedule": "aws/eventbridge-scheduler", "sqs": "aws/sqs", "sns": "aws/sns", "s3": "aws/s3",
		"eventBridge": "aws/eventbridge", "cognitoUserPool": "aws/cognito", "kafka": "apache/kafka",
	}
	slsPluginEmulators = map[string][]string{
		"serverless-offline":           {"aws/lambda", "aws/api-gateway"},
		"serverless-dynamodb-local":    {"aws/dynamodb"},
		"serverless-dynamodb":          {"aws/dynamodb"},
		"serverless-offline-sqs":       {"aws/sqs"},
		"serverless-s3-local":          {"aws/s3"},
		"serverless-offline-sns":       {"aws/sns"},
		"serverless-offline-scheduler": {"aws/eventbridge-scheduler"},
	}
)

func (d *detection) readServerless() {
	for _, file := range d.configFiles("serverless.yml", "serverless.yaml") {
		body := d.in.Config[file]
		provider := "aws"
		if m := slsProvider.FindSubmatch(body); m != nil {
			provider = string(m[1])
		}
		host := map[string]string{"aws": "aws/lambda", "google": "gcp/cloud-functions", "azure": "azure/functions"}[provider]
		p := d.declareID(host, file, 1, "Serverless Framework")
		if p == nil {
			continue
		}
		base := path.Dir(file)
		lines := strings.Split(strings.ReplaceAll(string(body), "\r\n", "\n"), "\n")
		inFunctions := false
		handlerFile := ""
		for i, l := range lines {
			t := strings.TrimSpace(l)
			if yamlIndent(l) == 0 && t != "" {
				inFunctions = t == "functions:"
				handlerFile = ""
				continue
			}
			if !inFunctions {
				continue
			}
			if m := slsHandler.FindStringSubmatch(l); m != nil {
				handlerFile = d.fileForHandler(m[1], base)
				d.runsOn(p, handlerFile, ref(file, i+1))
				continue
			}
			m := slsEvent.FindStringSubmatch(l)
			if m == nil || provider != "aws" {
				continue
			}
			target := d.declareID(slsEvents[m[1]], file, i+1, "Serverless "+m[1]+" event")
			if target == nil {
				continue
			}
			if m[1] == "schedule" {
				for _, next := range lines[i:min(i+4, len(lines))] {
					if sm := slsRate.FindStringSubmatch(next); sm != nil {
						addContent(target, "schedule", sm[1], map[string]any{"cron": sm[1]}, ref(file, i+1))
						if handlerFile != "" {
							target.Edges = append(target.Edges, Edge{FileID: handlerFile, Kind: "SCHEDULED_BY", Evidence: ref(file, i+1)})
						}
						break
					}
				}
			}
			if (m[1] == "http" || m[1] == "httpApi") && target != nil {
				for _, next := range lines[i:min(i+5, len(lines))] {
					if pm := regexp.MustCompile(`path:\s*["']?([^\s"'#]+)`).FindStringSubmatch(next); pm != nil {
						addContent(target, "route", pm[1], nil, ref(file, i+1))
						break
					}
				}
			}
		}
		d.hostFolder(p, file)
		// CloudFormation under resources: declares the rest.
		if bytes.Contains(body, []byte("AWS::")) {
			d.readTemplate(file, body)
		}
		for plugin, services := range slsPluginEmulators {
			if !regexp.MustCompile(`(?m)^\s*-\s*` + regexp.QuoteMeta(plugin) + `\s*$`).Match(body) {
				continue
			}
			for _, id := range services {
				if target := d.proposals[id]; target != nil {
					target.Implementations = append(target.Implementations, Implementation{Environment: "local", Kind: "emulator",
						Ref: plugin, Evidence: file, Source: "parser"})
				}
			}
		}
	}
}

// ---- Terraform ----

var (
	tfBlock     = regexp.MustCompile(`(?m)^\s*(resource|data)\s+"([A-Za-z0-9_]+)"\s+"([^"]+)"\s*\{`)
	tfModule    = regexp.MustCompile(`(?m)^\s*source\s*=\s*"(?:registry\.terraform\.io/)?terraform-(aws|google|azurerm)-modules/([a-z0-9-]+)/`)
	tfName      = regexp.MustCompile(`(?m)^\s*(name|bucket|function_name|table_name|queue_name)\s*=\s*"([^"$]+)"`)
	tfHandler   = regexp.MustCompile(`(?m)^\s*handler\s*=\s*"([^"$]+)"`)
	tfSchedule  = regexp.MustCompile(`(?m)^\s*(?:schedule_expression|schedule)\s*=\s*"([^"$]+)"`)
	tfContentOf = map[string]string{"database": "table", "queue": "topic", "storage": "bucket"}
)

func (d *detection) readTerraform() {
	idx := d.resources()
	var files []string
	for file := range d.in.Config {
		if strings.HasSuffix(file, ".tf") {
			files = append(files, file)
		}
	}
	sort.Strings(files)
	var lambda *Proposal
	lambdaConfig := ""
	for _, file := range files {
		body := d.in.Config[file]
		for _, m := range tfBlock.FindAllSubmatchIndex(body, -1) {
			typ := string(body[m[4]:m[5]])
			s, ok := idx.service(typ)
			if !ok {
				continue
			}
			line := lineAt(body, m[0])
			block := tfBlockBody(body, m[1]-1)
			p := d.declare(s, file, line, typ)
			if string(body[m[2]:m[3]]) == "data" {
				continue // an existing resource read by name: used, not declared
			}
			if kind := tfContentOf[s.Category]; kind != "" && (s.Category != "database" || s.Subtype == "document") {
				if nm := tfName.FindSubmatch(block); nm != nil {
					addContent(p, kind, string(nm[2]), nil, ref(file, line))
				}
			}
			if s.ID == "aws/lambda" && strings.HasPrefix(typ, "aws_lambda_function") {
				if hm := tfHandler.FindSubmatch(block); hm != nil {
					d.runsOn(p, d.fileForHandler(string(hm[1]), path.Dir(file)), ref(file, line))
					lambda, lambdaConfig = p, file
				}
			}
			if sm := tfSchedule.FindSubmatch(block); sm != nil && (s.Category == "scheduler" || strings.Contains(typ, "event_rule")) {
				target := p
				if s.Category != "scheduler" {
					target = d.declareID("aws/eventbridge-scheduler", file, line, typ+" schedule")
				}
				addContent(target, "schedule", string(sm[1]), map[string]any{"cron": string(sm[1])}, ref(file, line))
			}
		}
		for _, m := range tfModule.FindAllSubmatchIndex(body, -1) {
			if s, ok := idx.terraformModule(string(body[m[2]:m[3]]), string(body[m[4]:m[5]])); ok {
				d.declare(s, file, lineAt(body, m[0]), "module "+string(body[m[4]:m[5]]))
			}
		}
	}
	d.hostFolder(lambda, lambdaConfig)
}

// tfBlockBody is the text between a block's braces; open is the offset of {.
func tfBlockBody(body []byte, open int) []byte {
	depth := 0
	for i := open; i < len(body); i++ {
		switch body[i] {
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return body[open : i+1]
			}
		}
	}
	return body[open:]
}

// ---- Bicep and ARM ----

var (
	bicepResource = regexp.MustCompile(`(?m)^\s*resource\s+\w+\s+'([A-Za-z0-9.]+/[A-Za-z0-9./]+)@`)
	armResource   = regexp.MustCompile(`"type"\s*:\s*"(Microsoft\.[A-Za-z0-9.]+/[A-Za-z0-9./]+)"`)
)

func (d *detection) readBicep() {
	idx := d.resources()
	var files []string
	for file := range d.in.Config {
		if strings.HasSuffix(file, ".bicep") || (strings.HasSuffix(file, ".json") &&
			bytes.Contains(d.in.Config[file], []byte("deploymentTemplate.json"))) {
			files = append(files, file)
		}
	}
	sort.Strings(files)
	for _, file := range files {
		body := d.in.Config[file]
		re := armResource
		if strings.HasSuffix(file, ".bicep") {
			re = bicepResource
		}
		for _, m := range re.FindAllSubmatchIndex(body, -1) {
			typ := string(body[m[2]:m[3]])
			if s, ok := idx.service(typ); ok {
				d.declare(s, file, lineAt(body, m[0]), typ)
			}
		}
	}
}

// ---- Kubernetes and Helm ----

var (
	k8sKind     = regexp.MustCompile(`(?m)^kind:\s*["']?(Deployment|StatefulSet|DaemonSet|CronJob|Job|Pod|Service|Ingress)\b`)
	k8sImage    = regexp.MustCompile(`(?m)^\s*-?\s*image:\s*["']?([^\s"'#{}]+)`)
	k8sName     = regexp.MustCompile(`(?m)^metadata:\s*\n\s+name:\s*["']?([^\s"'#]+)`)
	k8sSchedule = regexp.MustCompile(`(?m)^\s+schedule:\s*["']([^"']+)["']`)
	helmDep     = regexp.MustCompile(`(?m)^\s*-\s*name:\s*["']?([a-z0-9-]+)`)
)

// k8sFolders are folders whose YAML is cluster configuration.
var k8sFolders = map[string]bool{"k8s": true, "kubernetes": true, "kube": true, "manifests": true, "deploy": true,
	"deployment": true, "deployments": true, "helm": true, "charts": true, "chart": true, "kustomize": true,
	"overlays": true, "base": true, "templates": true}

func isKubernetesPath(relPath string) bool {
	ext := path.Ext(relPath)
	if ext != ".yaml" && ext != ".yml" {
		return false
	}
	name := path.Base(relPath)
	if name == "Chart.yaml" || name == "kustomization.yaml" || name == "kustomization.yml" {
		return true
	}
	for _, part := range strings.Split(path.Dir(relPath), "/") {
		if k8sFolders[strings.ToLower(part)] {
			return true
		}
	}
	return false
}

func (d *detection) readKubernetes() {
	k8s, ok := d.in.Registry.Get("kubernetes/kubernetes")
	if !ok {
		return
	}
	var files []string
	for file := range d.in.Config {
		if isKubernetesPath(file) {
			files = append(files, file)
		}
	}
	sort.Strings(files)
	knownImage := func(image, file string, line int, detail string) {
		if at := strings.LastIndex(image, ":"); at > strings.LastIndex(image, "/") {
			image = image[:at]
		}
		for _, known := range composeImages {
			if known.service != "" && known.pattern.MatchString(image) {
				d.declareID(known.service, file, line, detail+" "+image)
				return
			}
		}
	}
	for _, file := range files {
		body := d.in.Config[file]
		if path.Base(file) == "Chart.yaml" {
			p := d.declare(k8s, file, 1, "Helm chart")
			d.hostHelmApplication(p, file)
			if at := bytes.Index(body, []byte("dependencies:")); at >= 0 {
				for _, m := range helmDep.FindAllSubmatchIndex(body[at:], -1) {
					knownImage(string(body[at+m[2]:at+m[3]]), file, lineAt(body, at+m[0]), "Helm dependency")
				}
			}
			continue
		}
		for _, doc := range splitYAMLDocuments(body) {
			kind := k8sKind.FindSubmatch(doc.text)
			if kind == nil || !bytes.Contains(doc.text, []byte("apiVersion:")) {
				continue
			}
			p := d.declare(k8s, file, doc.line, "manifest")
			for _, m := range k8sImage.FindAllSubmatchIndex(doc.text, -1) {
				knownImage(string(doc.text[m[2]:m[3]]), file, doc.line+lineAt(doc.text, m[0])-1, "image")
			}
			if string(kind[1]) == "CronJob" {
				name := "cronjob"
				if nm := k8sName.FindSubmatch(doc.text); nm != nil {
					name = string(nm[1])
				}
				if sm := k8sSchedule.FindSubmatch(doc.text); sm != nil {
					addContent(p, "schedule", name, map[string]any{"cron": string(sm[1])}, ref(file, doc.line))
				}
			}
		}
	}
}

type yamlDocument struct {
	text []byte
	line int
}

func splitYAMLDocuments(body []byte) []yamlDocument {
	var out []yamlDocument
	line, start, startLine := 1, 0, 1
	scanner := bufio.NewScanner(bytes.NewReader(body))
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	offset := 0
	for scanner.Scan() {
		text := scanner.Text()
		if strings.TrimRight(text, "\r") == "---" {
			out = append(out, yamlDocument{body[start:offset], startLine})
			start, startLine = offset+len(text)+1, line+1
		}
		offset += len(text) + 1
		line++
	}
	if start < len(body) {
		out = append(out, yamlDocument{body[start:], startLine})
	}
	return out
}

// ---- Cloudflare wrangler ----

var (
	wranglerMain   = regexp.MustCompile(`(?m)^\s*"?main"?\s*[=:]\s*"([^"]+)"`)
	wranglerBucket = regexp.MustCompile(`"?bucket_name"?\s*[=:]\s*"([^"]+)"`)
	wranglerQueue  = regexp.MustCompile(`"?queue"?\s*[=:]\s*"([^"]+)"`)
	wranglerD1     = regexp.MustCompile(`"?database_name"?\s*[=:]\s*"([^"]+)"`)
	wranglerCrons  = regexp.MustCompile(`"?crons"?\s*[=:]\s*\[([^\]]*)\]`)
	quoted         = regexp.MustCompile(`"([^"]+)"`)
)

func (d *detection) readWrangler() {
	for _, file := range d.configFiles("wrangler.toml", "wrangler.json", "wrangler.jsonc") {
		body := d.in.Config[file]
		p := d.declareID("cloudflare/workers", file, 1, "wrangler")
		if p == nil {
			continue
		}
		if m := wranglerMain.FindSubmatch(body); m != nil {
			d.runsOn(p, d.fileForHandler(string(m[1]), path.Dir(file)), file)
			d.hostFolder(p, file)
		}
		binding := func(key, service string, names *regexp.Regexp, kind string) {
			at := bytes.Index(body, []byte(key))
			if at < 0 {
				return
			}
			target := d.declareID(service, file, lineAt(body, at), "wrangler "+key)
			if names == nil {
				return
			}
			for _, m := range names.FindAllSubmatch(body, -1) {
				addContent(target, kind, string(m[1]), nil, file)
			}
		}
		binding("d1_databases", "cloudflare/d1", wranglerD1, "database")
		binding("kv_namespaces", "cloudflare/kv", nil, "")
		binding("r2_buckets", "cloudflare/r2", wranglerBucket, "bucket")
		binding("queues", "cloudflare/queues", wranglerQueue, "topic")
		if m := wranglerCrons.FindSubmatchIndex(body); m != nil {
			for _, c := range quoted.FindAllSubmatch(body[m[2]:m[3]], -1) {
				addContent(p, "schedule", string(c[1]), map[string]any{"cron": string(c[1])}, ref(file, lineAt(body, m[0])))
			}
		}
	}
}

// ---- Firebase ----

func (d *detection) readFirebase() {
	for _, file := range d.configFiles("firebase.json") {
		var config map[string]json.RawMessage
		if json.Unmarshal(d.in.Config[file], &config) != nil {
			continue
		}
		base := path.Dir(file)
		services := map[string]string{"hosting": "firebase/hosting", "functions": "gcp/cloud-functions",
			"firestore": "gcp/firestore", "storage": "gcp/gcs"}
		keys := make([]string, 0, len(services))
		for key := range services {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			raw, ok := config[key]
			if !ok {
				continue
			}
			p := d.declareID(services[key], file, lineAt(d.in.Config[file], bytes.Index(d.in.Config[file], []byte(`"`+key+`"`))), "firebase.json "+key)
			if key == "functions" && p != nil {
				var fn struct {
					Source string `json:"source"`
				}
				_ = json.Unmarshal(raw, &fn)
				if fn.Source == "" {
					fn.Source = "functions"
				}
				dir := path.Join(base, fn.Source)
				p.Contents = append(p.Contents, Content{Kind: "hosts", Name: folderLabel(dir),
					Detail: map[string]any{"dir": dir, "config": file}, Evidence: file})
			}
		}
		var emulators map[string]json.RawMessage
		if raw, ok := config["emulators"]; ok && json.Unmarshal(raw, &emulators) == nil {
			emulated := map[string]string{"auth": "firebase/auth", "firestore": "gcp/firestore", "functions": "gcp/cloud-functions",
				"storage": "gcp/gcs", "hosting": "firebase/hosting", "pubsub": "gcp/pubsub"}
			for key, id := range emulated {
				if _, ok := emulators[key]; !ok {
					continue
				}
				if p := d.declareID(id, file, 1, "firebase emulator"); p != nil {
					p.Implementations = append(p.Implementations, Implementation{Environment: "local", Kind: "emulator",
						Ref: "firebase emulators:" + key, Evidence: file, Source: "parser"})
				}
			}
		}
	}
}

// ---- Platform files that name what they run ----

var (
	gaeRuntime = regexp.MustCompile(`(?m)^runtime:\s*\S+`)
	azdHost    = regexp.MustCompile(`(?m)^\s+host:\s*["']?(containerapp|appservice|function|staticwebapp|aks)\b`)
	azdHosts   = map[string]string{"containerapp": "azure/container-apps", "appservice": "azure/app-service",
		"function": "azure/functions", "staticwebapp": "azure/static-web-apps", "aks": "kubernetes/kubernetes"}
)

func (d *detection) readPlatformFiles() {
	hostDir := func(id, file, detail string) {
		if p := d.declareID(id, file, 1, detail); p != nil {
			dir := path.Dir(file)
			for _, c := range p.Contents {
				if c.Kind == "hosts" && c.Detail["dir"] == dir {
					return
				}
			}
			p.Contents = append(p.Contents, Content{Kind: "hosts", Name: folderLabel(dir),
				Detail: map[string]any{"dir": dir, "config": file}, Evidence: file})
		}
	}
	for _, file := range d.configFiles("app.yaml") {
		if gaeRuntime.Match(d.in.Config[file]) {
			hostDir("gcp/app-engine", file, "app.yaml")
		}
	}
	for _, file := range d.configFiles("apprunner.yaml") {
		hostDir("aws/app-runner", file, "apprunner.yaml")
	}
	for _, file := range d.configFiles("amplify.yml", "amplify.yaml") {
		hostDir("aws/amplify", file, "amplify.yml")
	}
	for _, file := range d.configFiles("staticwebapp.config.json") {
		hostDir("azure/static-web-apps", file, "staticwebapp.config.json")
	}
	for _, file := range d.configFiles("host.json") {
		if bytes.Contains(d.in.Config[file], []byte("extensionBundle")) || bytes.Contains(d.in.Config[file], []byte(`"functionTimeout"`)) {
			hostDir("azure/functions", file, "host.json")
		}
	}
	for _, file := range d.configFiles("azure.yaml") {
		for _, m := range azdHost.FindAllSubmatch(d.in.Config[file], -1) {
			d.declareID(azdHosts[string(m[1])], file, 1, "azure.yaml host "+string(m[1]))
		}
	}
}

// ---- Deploy commands in CI ----

// deploySteps are commands and actions that deploy to a service. A project
// deploying there runs on it even when no other file says so.
var deploySteps = []struct {
	pattern *regexp.Regexp
	service string
}{
	{regexp.MustCompile(`\bsam\s+deploy\b`), "aws/lambda"},
	{regexp.MustCompile(`\b(?:serverless|sls)\s+deploy\b`), "aws/lambda"},
	{regexp.MustCompile(`\baws\s+lambda\s+update-function-code\b`), "aws/lambda"},
	{regexp.MustCompile(`\baws\s+s3\s+(?:sync|cp)\b`), "aws/s3"},
	{regexp.MustCompile(`\baws\s+cloudfront\s+create-invalidation\b`), "aws/cloudfront"},
	{regexp.MustCompile(`\baws\s+ecs\s+update-service\b|amazon-ecs-deploy-task-definition`), "aws/ecs"},
	{regexp.MustCompile(`\beb\s+deploy\b|beanstalk-deploy`), "aws/elastic-beanstalk"},
	{regexp.MustCompile(`\bgcloud\s+run\s+deploy\b|deploy-cloudrun`), "gcp/cloud-run"},
	{regexp.MustCompile(`\bgcloud\s+functions\s+deploy\b|deploy-cloud-functions`), "gcp/cloud-functions"},
	{regexp.MustCompile(`\bgcloud\s+app\s+deploy\b|deploy-appengine`), "gcp/app-engine"},
	{regexp.MustCompile(`\bwrangler\s+(?:deploy|publish)\b|cloudflare/wrangler-action`), "cloudflare/workers"},
	{regexp.MustCompile(`\bwrangler\s+pages\s+deploy\b|cloudflare/pages-action`), "cloudflare/pages"},
	{regexp.MustCompile(`azure/webapps-deploy`), "azure/app-service"},
	{regexp.MustCompile(`(?i)azure/functions-action`), "azure/functions"},
	{regexp.MustCompile(`(?i)azure/static-web-apps-deploy`), "azure/static-web-apps"},
	{regexp.MustCompile(`(?i)azure/container-apps-deploy-action|\baz\s+containerapp\s+up\b`), "azure/container-apps"},
	{regexp.MustCompile(`\bkubectl\s+apply\b|\bhelm\s+(?:upgrade|install)\b`), "kubernetes/kubernetes"},
	{regexp.MustCompile(`\bvercel\s+(?:deploy|--prod)\b|amondnet/vercel-action`), "vercel/platform"},
	{regexp.MustCompile(`\bnetlify\s+deploy\b`), "netlify/platform"},
	{regexp.MustCompile(`akhileshns/heroku-deploy|git\s+push\s+heroku\b`), "heroku/platform"},
	{regexp.MustCompile(`\bfirebase\s+deploy\b`), "firebase/hosting"},
}

// isDeployConfig is a CI file deploy commands are read from.
func isDeployConfig(file string) bool {
	name := path.Base(file)
	return path.Dir(file) == ".github/workflows" || name == ".gitlab-ci.yml" || name == "cloudbuild.yaml" ||
		name == "cloudbuild.yml" || name == "azure-pipelines.yml" || name == "buildspec.yml" || name == "bitbucket-pipelines.yml"
}

func (d *detection) readDeploySteps() {
	var files []string
	for file := range d.in.Config {
		if isDeployConfig(file) {
			files = append(files, file)
		}
	}
	sort.Strings(files)
	for _, file := range files {
		body := d.in.Config[file]
		for _, step := range deploySteps {
			if loc := step.pattern.FindIndex(body); loc != nil {
				p := d.declareID(step.service, file, lineAt(body, loc[0]), "deploys with "+strings.TrimSpace(string(body[loc[0]:loc[1]])))
				if p != nil && step.service == "azure/static-web-apps" {
					d.readStaticWebAppWorkflow(p, file)
				}
			}
		}
	}
}
