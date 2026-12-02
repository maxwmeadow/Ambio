package infradetect

import (
	"sort"
	"strings"

	sitter "github.com/smacker/go-tree-sitter"
)

// An empty entry is sticky when the same variable names different resources.
func uniqueBinding(bindings map[string]string, key, value string) {
	if previous, exists := bindings[key]; exists && previous != value {
		value = ""
	}
	bindings[key] = value
}

func dynamoResourceCall(node *sitter.Node, source []byte) bool {
	if node == nil || node.Type() != "call" {
		return false
	}
	callee := node.ChildByFieldName("function")
	if callee == nil || callee.Content(source) != "boto3.resource" {
		return false
	}
	args, _ := pythonArguments(node.ChildByFieldName("arguments"), source)
	return len(args) > 0 && pythonResourceName(args[0], source) == "dynamodb"
}

func (d *detection) dynamoTableHandles(root *sitter.Node, source []byte) map[string]string {
	resources := map[string]bool{}
	tables := map[string]string{}
	for _, statement := range namedChildren(root) {
		assignment := statement.NamedChild(0)
		if statement.Type() != "expression_statement" || assignment == nil || assignment.Type() != "assignment" {
			continue
		}
		left, right := assignment.ChildByFieldName("left"), assignment.ChildByFieldName("right")
		if left == nil || left.Type() != "identifier" || right == nil {
			continue
		}
		variable := left.Content(source)
		resources[variable] = dynamoResourceCall(right, source)
		tableName := ""
		if right.Type() == "call" {
			if callee := right.ChildByFieldName("function"); callee != nil && callee.Type() == "attribute" {
				object, attribute := callee.ChildByFieldName("object"), callee.ChildByFieldName("attribute")
				if object != nil && attribute != nil && attribute.Content(source) == "Table" &&
					(resources[object.Content(source)] || dynamoResourceCall(object, source)) {
					if args, _ := pythonArguments(right.ChildByFieldName("arguments"), source); len(args) > 0 {
						tableName = pythonResourceName(args[0], source)
						if args[0].Type() == "subscript" {
							env := args[0].ChildByFieldName("value")
							key := args[0].ChildByFieldName("subscript")
							if env != nil && env.Content(source) == "os.environ" {
								tableName = d.dynamoEnvTables[pythonResourceName(key, source)]
							}
						}
					}
				}
			}
		}
		uniqueBinding(tables, variable, tableName)
	}
	return tables
}

// Resolve Python boto3 Table handles by literal name or a unique CDK Lambda
// environment binding. Key fields are names seen in calls into that table.
func (d *detection) extractDynamoUsage() {
	p := d.proposals["aws/dynamodb"]
	if p == nil {
		return
	}
	files := map[string]File{}
	for _, edge := range p.Edges {
		if edge.Kind == "USES" || edge.Kind == "IMPLEMENTS" {
			f := d.files[edge.FileID]
			if f.Language == "python" && !isTestFile(f.RelPath) {
				files[edge.FileID] = f
			}
		}
	}
	ids := make([]string, 0, len(files))
	for id := range files {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return files[ids[i]].RelPath < files[ids[j]].RelPath })
	observed := map[string]map[string]bool{}
	for _, id := range ids {
		d.extractDynamoFile(p, files[id], observed)
	}
	for i := range p.Contents {
		item := &p.Contents[i]
		fields := observed[item.Name]
		if item.Kind != "table" || len(fields) == 0 {
			continue
		}
		keys := make([]string, 0, len(fields))
		for key := range fields {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		if item.Detail == nil {
			item.Detail = map[string]any{}
		}
		item.Detail["observedKeyFields"] = keys
	}
}

func (d *detection) extractDynamoFile(p *Proposal, file File, observed map[string]map[string]bool) {
	source := d.in.ReadSource(file.RelPath)
	if !strings.Contains(string(source), ".Table(") {
		return
	}
	tree := parsePythonTree(source)
	if tree == nil {
		return
	}
	defer tree.Close()
	root := tree.RootNode()
	tables := d.dynamoTableHandles(root, source)
	seen := map[[2]string]bool{}
	var visit func(*sitter.Node)
	visit = func(node *sitter.Node) {
		if node.Type() == "call" {
			name, method := dynamoTableOperation(node, source, tables)
			if name != "" && method != "" {
				kind := "READS"
				switch method {
				case "put_item", "update_item", "delete_item":
					kind = "WRITES"
				}
				evidence := ref(file.RelPath, int(node.StartPoint().Row)+1)
				key := [2]string{name, kind}
				if !seen[key] {
					seen[key] = true
					p.Edges = append(p.Edges, Edge{FileID: file.ID, Kind: kind, Item: name, Evidence: evidence})
					addContent(p, "table", name, map[string]any{"resourceSource": "reference"}, evidence)
				}
				_, props := pythonArguments(node.ChildByFieldName("arguments"), source)
				if dict := props["Key"]; dict != nil && dict.Type() == "dictionary" {
					for _, pair := range namedChildren(dict) {
						if field := pythonResourceName(pair.ChildByFieldName("key"), source); field != "" {
							if observed[name] == nil {
								observed[name] = map[string]bool{}
							}
							observed[name][field] = true
						}
					}
				}
			}
		}
		for _, child := range namedChildren(node) {
			visit(child)
		}
	}
	visit(root)
}

func dynamoTableOperation(node *sitter.Node, source []byte, tables map[string]string) (string, string) {
	callee := node.ChildByFieldName("function")
	if callee == nil || callee.Type() != "attribute" {
		return "", ""
	}
	object, attribute := callee.ChildByFieldName("object"), callee.ChildByFieldName("attribute")
	if object == nil || object.Type() != "identifier" || attribute == nil {
		return "", ""
	}
	method := attribute.Content(source)
	switch method {
	case "get_item", "query", "scan", "put_item", "update_item", "delete_item":
		return tables[object.Content(source)], method
	}
	return "", ""
}
