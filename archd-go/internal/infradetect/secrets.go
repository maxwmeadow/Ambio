package infradetect

import (
	"path"
	"regexp"
	"sort"
	"strings"
)

// Secret stores are the secrets role (docs/INFRA.md): a store is proposed only
// from direct evidence - code calling it, infrastructure as code creating it,
// a cluster injecting from it - and the secrets the project reads by name are
// its contract and the project's requirements. Names only: a value is never
// read, let alone kept.

// secretCalls name a secret in code, by store.
var secretCalls = map[string][]*regexp.Regexp{
	"aws/secrets-manager": {
		regexp.MustCompile(`\bSecretId\s*["']?\s*[:=]\s*["']([\w/+=.@-]+)["']`),
		regexp.MustCompile(`\bget_secret(?:_value)?\(\s*["']([\w/+=.@-]+)["']`),
	},
	"aws/parameter-store": {
		regexp.MustCompile(`\bget_parameters?(?:_by_path)?\(\s*(?:Name|Path)\s*=\s*["']([\w/.-]+)["']`),
		regexp.MustCompile(`\bGetParameter(?:s|sByPath)?Command\(\s*\{\s*(?:Name|Path)\s*:\s*["']([\w/.-]+)["']`),
		regexp.MustCompile(`\bgetParameter\(\s*["'](/[\w/.-]+)["']`),
	},
	"azure/key-vault": {
		regexp.MustCompile(`\.(?:get_secret|getSecret|GetSecret|GetSecretAsync)\(\s*["']([\w-]+)["']`),
	},
	"gcp/secret-manager": {
		regexp.MustCompile(`secrets/([\w-]+)/versions`),
		regexp.MustCompile(`\bsecret_version_path\([^)]*?,\s*["']([\w-]+)["']`),
	},
	"hashicorp/vault": {
		regexp.MustCompile(`\bread_secret(?:_version)?\(\s*(?:path\s*=\s*)?["']([\w/.-]+)["']`),
		regexp.MustCompile(`\b(?:vault|client|kv)\.(?:read|get|kv2?\.get)\(\s*["']([\w/.-]+)["']`),
		regexp.MustCompile(`\bvault\.logical\(\)\.read\(\s*"([\w/.-]+)"`),
	},
}

// extractSecrets lists the secrets files read from each store they use.
func (d *detection) extractSecrets() {
	for id, patterns := range secretCalls {
		p := d.proposals[id]
		if p == nil {
			continue
		}
		visited := map[string]bool{}
		for _, edge := range append([]Edge(nil), p.Edges...) {
			if visited[edge.FileID] || (edge.Kind != "USES" && edge.Kind != "IMPLEMENTS") {
				continue
			}
			visited[edge.FileID] = true
			file := d.files[edge.FileID]
			if isTestFile(file.RelPath) {
				continue
			}
			source := d.in.ReadSource(file.RelPath)
			for _, re := range patterns {
				for _, m := range re.FindAllSubmatchIndex(source, -1) {
					d.requireSecret(p, string(source[m[2]:m[3]]), ref(file.RelPath, lineAt(source, m[0])), edge.FileID)
				}
			}
		}
	}
}

// requireSecret records a secret the project reads from a store: a content
// of the store, a READS relationship from the reading file, and a requirement
// the store must fill for the project to run.
func (d *detection) requireSecret(p *Proposal, name, evidence, fileID string) {
	addContent(p, "secret", name, nil, evidence)
	if fileID != "" {
		p.Edges = append(p.Edges, Edge{FileID: fileID, Kind: "READS", Item: name, Evidence: evidence})
	}
	for _, r := range d.requirement {
		if r.Kind == "secret" && r.Name == name {
			return
		}
	}
	d.requirement = append(d.requirement, Requirement{Name: name, Kind: "secret", Service: p.Service, Evidence: evidence})
}

var (
	// Vault Agent injection annotations name the secret path:
	// vault.hashicorp.com/agent-inject-secret-db: "database/creds/app".
	vaultInject = regexp.MustCompile(`vault\.hashicorp\.com/agent-inject-secret-[\w.-]+["']?\s*:\s*["']?([\w/.-]+)`)
	// consul-template and Vault Agent templates: {{ with secret "kv/data/db" }},
	// also inside an HCL string (secret \"kv/data/db\").
	vaultTemplate = regexp.MustCompile(`\{\{-?\s*(?:with|range)?\s*secret\s+\\?"([\w/.{}-]+)\\?"`)
	// A Helm value spliced into an escaped template: `}}{{ .Values.env.vaultEnv }}{{`
	// reads as {vaultEnv} in the secret's path.
	helmSplice = regexp.MustCompile("`\\}\\}\\{\\{-?\\s*\\.Values\\.(?:[\\w]+\\.)*(\\w+)\\s*-?\\}\\}\\{\\{`")
	// A cluster or chart that talks to Vault without naming secrets.
	vaultMention = regexp.MustCompile(`vault\.hashicorp\.com/|\bVAULT_ADDR\b|\bhashicorp/vault\b|\bvault-agent\b`)
)

// isVaultTemplate is a file Vault Agent or consul-template renders.
func isVaultTemplate(relPath string) bool {
	switch path.Ext(relPath) {
	case ".ctmpl", ".hcl", ".tpl", ".tmpl":
		return true
	}
	return false
}

// readSecretStores proposes Vault from the cluster configuration and
// templates that read it, with the secrets they name.
func (d *detection) readSecretStores() {
	s, ok := d.in.Registry.Get("hashicorp/vault")
	if !ok {
		return
	}
	var files []string
	for file := range d.in.Config {
		if isKubernetesPath(file) || isVaultTemplate(file) || isDeployConfig(file) {
			files = append(files, file)
		}
	}
	sort.Strings(files)
	for _, file := range files {
		body := helmSplice.ReplaceAll(d.in.Config[file], []byte("{$1}"))
		var names [][2]int
		for _, re := range []*regexp.Regexp{vaultInject, vaultTemplate} {
			for _, m := range re.FindAllSubmatchIndex(body, -1) {
				names = append(names, [2]int{m[2], m[3]})
			}
		}
		mention := vaultMention.FindIndex(body)
		if len(names) == 0 && mention == nil {
			continue
		}
		line := 1
		if mention != nil {
			line = lineAt(body, mention[0])
		} else {
			line = lineAt(body, names[0][0])
		}
		p := d.declare(s, file, line, "Vault")
		for _, n := range names {
			name := string(body[n[0]:n[1]])
			if strings.Contains(name, "{{") || strings.Contains(name, "$") {
				continue
			}
			d.requireSecret(p, name, ref(file, lineAt(body, n[0])), "")
		}
	}
}
