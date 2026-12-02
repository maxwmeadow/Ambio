package infradetect

import (
	"context"
	"regexp"
	"strings"

	sitter "github.com/smacker/go-tree-sitter"
	"github.com/smacker/go-tree-sitter/python"
)

var cdkPythonModule = regexp.MustCompile(`^(?:aws_cdk\.)?(aws_\w+)(?:\s+as\s+(\w+))?$`)
var resourceName = regexp.MustCompile(`^[\w.-]+$`)
var cdkRuntime = regexp.MustCompile(`^(?:PYTHON|NODEJS|JAVA|DOTNET|GO|RUBY|PROVIDED)(?:_[\w]+)?$`)

// Read properties within each construct's argument list. The same stack can
// declare several resources of one service, all with different options.
func (d *detection) readPythonCDKProperties(file string, source []byte, declared map[string]*Proposal) {
	if declared["aws/dynamodb"] == nil && declared["aws/s3"] == nil && declared["aws/cognito"] == nil && declared["aws/lambda"] == nil {
		return
	}
	tree := parsePythonTree(source)
	if tree == nil {
		return
	}
	defer tree.Close()

	aliases := map[string]string{}
	root := tree.RootNode()
	for _, node := range namedChildren(root) {
		if node.Type() != "import_statement" && node.Type() != "import_from_statement" {
			continue
		}
		if node.Type() == "import_from_statement" {
			module := node.ChildByFieldName("module_name")
			if module == nil || module.Content(source) != "aws_cdk" {
				continue
			}
		}
		for _, name := range namedChildren(node) {
			if m := cdkPythonModule.FindStringSubmatch(name.Content(source)); m != nil {
				alias := m[2]
				if alias == "" {
					alias = name.Content(source)
				}
				aliases[alias] = m[1]
			}
		}
	}

	constants := map[string]string{}
	for _, statement := range namedChildren(root) {
		assignment := statement.NamedChild(0)
		if statement.Type() != "expression_statement" || assignment == nil || assignment.Type() != "assignment" {
			continue
		}
		name := assignment.ChildByFieldName("left")
		if name != nil && name.Type() == "identifier" {
			uniqueBinding(constants, name.Content(source), pythonResourceName(assignment.ChildByFieldName("right"), source))
		}
	}

	tableVars := map[string]string{}
	dictionaryVars := map[string]*sitter.Node{}
	var environments []*sitter.Node
	var visit func(*sitter.Node)
	visit = func(node *sitter.Node) {
		if node.Type() == "call" {
			if callee := node.ChildByFieldName("function"); callee != nil {
				function := callee.Content(source)
				if dot := strings.LastIndexByte(function, '.'); dot >= 0 {
					prefix, construct := function[:dot], function[dot+1:]
					if construct == "from_table_name" {
						prefix, _ = strings.CutSuffix(prefix, ".Table")
					}
					if aliases[prefix] == "aws_lambda" && construct == "Function" {
						_, props := pythonArguments(node.ChildByFieldName("arguments"), source)
						if env := props["environment"]; env != nil {
							environments = append(environments, env)
						}
					}
					table := d.readPythonCDKConstruct(declared, aliases[prefix], construct, node, source, file, constants)
					if table != "" {
						parent := node.Parent()
						if parent != nil && parent.Type() == "assignment" && parent.ChildByFieldName("right") == node {
							if target := parent.ChildByFieldName("left"); target != nil {
								uniqueBinding(tableVars, target.Content(source), table)
							}
						}
					}
				}
			}
		}
		if node.Type() == "assignment" {
			target, value := node.ChildByFieldName("left"), node.ChildByFieldName("right")
			if target != nil && target.Type() == "identifier" && value != nil && value.Type() == "dictionary" {
				name := target.Content(source)
				if _, duplicate := dictionaryVars[name]; duplicate {
					value = nil
				}
				dictionaryVars[name] = value
			}
		}
		for _, child := range namedChildren(node) {
			visit(child)
		}
	}
	visit(root)

	if len(tableVars) == 0 {
		return
	}
	if d.dynamoEnvTables == nil {
		d.dynamoEnvTables = map[string]string{}
	}
	for _, env := range environments {
		if env.Type() == "identifier" {
			env = dictionaryVars[env.Content(source)]
		}
		if env == nil || env.Type() != "dictionary" {
			continue
		}
		for _, pair := range namedChildren(env) {
			key := pythonResourceName(pair.ChildByFieldName("key"), source)
			value := pair.ChildByFieldName("value")
			if key == "" || value == nil {
				continue
			}
			target, ok := strings.CutSuffix(value.Content(source), ".table_name")
			if ok && tableVars[target] != "" {
				uniqueBinding(d.dynamoEnvTables, key, tableVars[target])
			}
		}
	}
}

func parsePythonTree(source []byte) *sitter.Tree {
	if len(source) == 0 {
		return nil
	}
	parser := sitter.NewParser()
	defer parser.Close()
	parser.SetLanguage(python.GetLanguage())
	tree, err := parser.ParseCtx(context.Background(), nil, source)
	if err != nil {
		return nil
	}
	return tree
}

func namedChildren(node *sitter.Node) []*sitter.Node {
	children := make([]*sitter.Node, 0, node.NamedChildCount())
	for i := 0; i < int(node.NamedChildCount()); i++ {
		children = append(children, node.NamedChild(i))
	}
	return children
}

func pythonArguments(args *sitter.Node, source []byte) ([]*sitter.Node, map[string]*sitter.Node) {
	var positional []*sitter.Node
	keywords := map[string]*sitter.Node{}
	if args == nil {
		return positional, keywords
	}
	for _, arg := range namedChildren(args) {
		switch arg.Type() {
		case "keyword_argument":
			if name := arg.ChildByFieldName("name"); name != nil {
				keywords[name.Content(source)] = arg.ChildByFieldName("value")
			}
		case "comment":
		default:
			positional = append(positional, arg)
		}
	}
	return positional, keywords
}

func pythonResourceName(node *sitter.Node, source []byte) string {
	if node == nil || node.Type() != "string" {
		return ""
	}
	value := strings.Trim(node.Content(source), "'\"")
	if resourceName.MatchString(value) {
		return value
	}
	return ""
}

func cdkDynamoKey(node *sitter.Node, source []byte) string {
	if node == nil || node.Type() != "call" {
		return ""
	}
	_, key := pythonArguments(node.ChildByFieldName("arguments"), source)
	name := pythonResourceName(key["name"], source)
	if typ := key["type"]; name != "" && typ != nil {
		_, attr, _ := strings.Cut(typ.Content(source), ".AttributeType.")
		switch attr {
		case "STRING", "NUMBER", "BINARY":
			return name + " (" + strings.ToLower(attr) + ")"
		}
	}
	return name
}

func (d *detection) readPythonCDKConstruct(declared map[string]*Proposal, module, construct string, node *sitter.Node, source []byte, file string, constants map[string]string) string {
	var service, kind, nameProperty string
	switch {
	case module == "aws_dynamodb" && (construct == "Table" || construct == "TableV2" || construct == "from_table_name"):
		service, kind, nameProperty = "aws/dynamodb", "table", "table_name"
	case module == "aws_s3" && construct == "Bucket":
		service, kind, nameProperty = "aws/s3", "bucket", "bucket_name"
	case module == "aws_cognito" && construct == "UserPool":
		service, kind, nameProperty = "aws/cognito", "user_pool", "user_pool_name"
	case module == "aws_lambda" && construct == "Function":
		service, kind, nameProperty = "aws/lambda", "function", "function_name"
	default:
		return ""
	}
	proposal := declared[service]
	if proposal == nil {
		return ""
	}
	args, props := pythonArguments(node.ChildByFieldName("arguments"), source)
	evidence := ref(file, int(node.StartPoint().Row)+1)
	detail := map[string]any{}
	name := pythonResourceName(props[nameProperty], source)
	if construct == "from_table_name" {
		table := props["table_name"]
		if len(args) >= 3 {
			table = args[2]
		}
		name = pythonResourceName(table, source)
		if table != nil && table.Type() == "identifier" && resourceName.MatchString(constants[table.Content(source)]) {
			name = constants[table.Content(source)]
		}
		if name != "" {
			addResourceContent(proposal, kind, name, map[string]any{"resourceSource": "reference"}, evidence)
		}
		return name
	}
	if name == "" && len(args) >= 2 {
		name = pythonResourceName(args[1], source)
		detail["resourceSource"] = "construct"
	}
	if name == "" {
		return ""
	}
	switch kind {
	case "table":
		if key := cdkDynamoKey(props["partition_key"], source); key != "" {
			detail["partitionKey"] = key
		}
		if key := cdkDynamoKey(props["sort_key"], source); key != "" {
			detail["sortKey"] = key
		}
	case "bucket":
		pythonBool(detail, "versioning", props["versioned"])
		pythonBool(detail, "requireTLS", props["enforce_ssl"])
		if encryption := props["encryption"]; encryption != nil {
			_, value, _ := strings.Cut(encryption.Content(source), ".BucketEncryption.")
			switch value {
			case "S3_MANAGED", "KMS", "KMS_MANAGED", "DSSE", "DSSE_MANAGED":
				detail["encryption"] = value
			}
		}
		if access := props["block_public_access"]; access != nil &&
			strings.HasSuffix(access.Content(source), ".BlockPublicAccess.BLOCK_ALL") {
			detail["blockPublicAccess"] = true
		}
	case "user_pool":
		pythonBool(detail, "selfSignUp", props["self_sign_up_enabled"])
		if options := props["sign_in_aliases"]; options != nil && options.Type() == "call" {
			_, aliases := pythonArguments(options.ChildByFieldName("arguments"), source)
			var signIn []string
			for _, alias := range []string{"username", "email", "phone", "preferred_username"} {
				if enabled := aliases[alias]; enabled != nil && enabled.Type() == "true" {
					signIn = append(signIn, strings.ReplaceAll(alias, "_", " "))
				}
			}
			if len(signIn) > 0 {
				detail["signIn"] = signIn
			}
		}
	case "function":
		if handler := pythonResourceName(props["handler"], source); handler != "" {
			detail["handler"] = handler
		}
		if runtime := props["runtime"]; runtime != nil {
			_, value, _ := strings.Cut(runtime.Content(source), ".Runtime.")
			if cdkRuntime.MatchString(value) {
				detail["runtime"] = value
			}
		}
	}
	addResourceContent(proposal, kind, name, detail, evidence)
	if kind == "table" {
		return name
	}
	return ""
}

func pythonBool(detail map[string]any, key string, node *sitter.Node) {
	if node != nil && (node.Type() == "true" || node.Type() == "false") {
		detail[key] = node.Type() == "true"
	}
}

// Prefer a declaration over a reference to the same resource. Keep the
// evidence from whichever record supplied the properties.
func addResourceContent(p *Proposal, kind, name string, detail map[string]any, evidence string) {
	for i, item := range p.Contents {
		if item.Kind != kind || item.Name != name {
			continue
		}
		if len(item.Detail) == 0 || (item.Detail["resourceSource"] == "reference" && detail["resourceSource"] != "reference") {
			p.Contents[i] = Content{Kind: kind, Name: name, Detail: detail, Evidence: evidence}
		}
		return
	}
	addContent(p, kind, name, detail, evidence)
}
