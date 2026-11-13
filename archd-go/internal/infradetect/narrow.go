package infradetect

import (
	"regexp"
	"sort"
	"strings"
	"sync"

	"ambio.local/archd/internal/registry"
)

var (
	urlLiteral = regexp.MustCompile("[\"'`]([a-z][a-z0-9+.-]*://[^\"'`\\s]*)")
	// The client a shared SDK creates: boto3.client("s3"),
	// session.resource(service_name="dynamodb"), new AWS.DynamoDB(),
	// Aws::S3::Client.
	clientLiterals = []*regexp.Regexp{
		regexp.MustCompile(`\.(?:client|resource|Client)\(\s*(?:service_name\s*=\s*)?["']([A-Za-z0-9_-]+)["']`),
		regexp.MustCompile(`\bnew\s+AWS\.([A-Z][A-Za-z0-9]+)`),
		regexp.MustCompile(`\bAws::([A-Z][A-Za-z0-9]+)::(?:Client|Resource)\b`),
	}
	patternMu    sync.Mutex
	patternCache = map[string]*regexp.Regexp{}
)

// compiled returns a registry pattern compiled once; nil when it is invalid.
func compiled(pattern string) *regexp.Regexp {
	patternMu.Lock()
	defer patternMu.Unlock()
	re, ok := patternCache[pattern]
	if !ok {
		re, _ = regexp.Compile(pattern)
		patternCache[pattern] = re
	}
	return re
}

// clientKey compares client names without case, hyphens or underscores:
// "cognito-idp", "CognitoIdp" and "cognito_idp" are one client.
func clientKey(name string) string {
	return strings.NewReplacer("-", "", "_", "").Replace(strings.ToLower(name))
}

// notInfrastructure are clients of a shared SDK that reach no role: identity,
// permissions, configuration, the account itself.
var notInfrastructure = map[string]bool{
	"sts": true, "iam": true, "kms": true, "sso": true,
	"ssooidc": true, "organizations": true, "account": true, "ce": true, "pricing": true,
	"cloudformation": true, "ec2": true, "acm": true, "route53": true, "servicequotas": true,
	"ecr": true, "xray": true, "config": true, "credentials": true, "sharedinifilecredentials": true,
	"endpoint": true,
}

// sourceFacts is what one file says about the services it reaches.
type sourceFacts struct {
	text    []byte
	urls    []string
	clients []string // clientKey form
}

// facts reads a file once for the evidence that settles shared packages. The
// URLs of the files it imports count too: OpenAI(base_url=GROQ_BASE_URL) with
// the constant in llm_config.py is Groq.
func (d *detection) facts(file File) *sourceFacts {
	if f, ok := d.sourceFacts[file.ID]; ok {
		return f
	}
	var f *sourceFacts
	if d.in.ReadSource != nil {
		if source := d.in.ReadSource(file.RelPath); source != nil {
			f = &sourceFacts{text: source}
			for _, m := range urlLiteral.FindAllSubmatch(source, -1) {
				f.urls = append(f.urls, string(m[1]))
			}
			for _, re := range clientLiterals {
				for _, m := range re.FindAllSubmatch(source, -1) {
					f.clients = append(f.clients, clientKey(string(m[1])))
				}
			}
		}
	}
	for _, id := range append([]string{file.ID}, d.imports[file.ID]...) {
		for _, u := range d.urlsByFile[id] {
			if f == nil {
				f = &sourceFacts{}
			}
			f.urls = append(f.urls, u.URL)
		}
	}
	d.sourceFacts[file.ID] = f
	return f
}

// matchURLs proposes the services a file calls over plain HTTP: a URL literal
// matching a service's URL pattern (fetch to api.deepgram.com, httpx to
// directline.botframework.com) is the file using it. Hosting URLs (a link to
// the deployed site) are evidence for the platform without a relationship.
func (d *detection) matchURLs() {
	var services []registry.Service
	for _, s := range d.in.Registry.All() {
		if s.Detect != nil && len(s.Detect.URLPatterns) > 0 && s.Provider != "generic" {
			services = append(services, s)
		}
	}
	sort.Slice(services, func(i, j int) bool { return services[i].ID < services[j].ID })
	refs := append([]URLRef(nil), d.in.URLs...)
	sort.Slice(refs, func(i, j int) bool {
		if refs[i].FileID != refs[j].FileID {
			return refs[i].FileID < refs[j].FileID
		}
		return refs[i].Line < refs[j].Line
	})
	seen := map[string]bool{}
	for _, u := range refs {
		file, ok := d.files[u.FileID]
		if !ok {
			continue
		}
		known := false
		at := ref(file.RelPath, u.Line)
		for _, s := range services {
			if !urlNames(s, u.URL) {
				continue
			}
			known = true
			key := s.ID + "|" + u.FileID
			if seen[key] {
				continue
			}
			seen[key] = true
			p := d.proposal(s)
			p.Evidence = append(p.Evidence, Evidence{Signal: "url", Ref: at, Detail: urlHost(u.URL)})
			if s.Category != "platform" {
				d.usesOnce(p, u.FileID, at+" (calls "+urlHost(u.URL)+")")
			}
		}
		// An API the registry does not know, called by its api. host
		// (api.apollo.io): an External API node per vendor.
		if vendor := apiVendor(urlHost(u.URL)); !known && vendor != "" {
			if s, ok := d.in.Registry.Get("generic/http-api"); ok && !seen["api|"+vendor+"|"+u.FileID] {
				seen["api|"+vendor+"|"+u.FileID] = true
				p := d.instance(s, vendor)
				p.Evidence = append(p.Evidence, Evidence{Signal: "url", Ref: at, Detail: urlHost(u.URL)})
				d.usesOnce(p, u.FileID, at+" (calls "+urlHost(u.URL)+")")
			}
		}
	}
}

func (d *detection) usesOnce(p *Proposal, fileID, evidence string) {
	for _, e := range p.Edges {
		if e.FileID == fileID {
			return
		}
	}
	p.Edges = append(p.Edges, Edge{FileID: fileID, Kind: "USES", Evidence: evidence})
}

// apiVendor names the vendor behind an API host: api.apollo.io is Apollo.
// Only api.<vendor>.<tld> hosts count; internal, local and example hosts never.
func apiVendor(host string) string {
	host = strings.ToLower(host)
	if at := strings.LastIndex(host, ":"); at >= 0 {
		host = host[:at]
	}
	labels := strings.Split(host, ".")
	if len(labels) < 3 || labels[0] != "api" || strings.ContainsAny(host, "{}$*") {
		return ""
	}
	vendor := labels[len(labels)-2]
	switch labels[len(labels)-1] {
	case "local", "internal", "svc", "test", "localhost", "lan", "corp":
		return ""
	}
	switch vendor {
	case "example", "co", "com", "gov", "edu", "amazonaws", "azure", "googleapis", "windows", "nuget", "npmjs", "github":
		return ""
	}
	if vendor == "" || vendor[0] >= '0' && vendor[0] <= '9' {
		return ""
	}
	return strings.ToUpper(vendor[:1]) + vendor[1:]
}

func urlNames(s registry.Service, url string) bool {
	for _, pattern := range s.Detect.URLPatterns {
		if re := compiled(pattern); re != nil && re.MatchString(url) {
			return true
		}
	}
	return false
}

// urlHost is a URL's host, for evidence: never its path or query.
func urlHost(url string) string {
	rest := url
	if at := strings.Index(rest, "://"); at >= 0 {
		rest = rest[at+3:]
	}
	if at := strings.IndexAny(rest, "/?#"); at >= 0 {
		rest = rest[:at]
	}
	if at := strings.LastIndex(rest, "@"); at >= 0 {
		rest = rest[at+1:] // credentials in a connection string are never kept
	}
	return rest
}

// namedBy reports whether the file names the service: a connection URL
// (SQLAlchemy with "postgresql://..." is Postgres), the client it creates
// (boto3.client("s3") is S3) or one of the service's code patterns
// (getFirestore( for the firebase package).
func namedBy(s registry.Service, f *sourceFacts) bool {
	if f == nil || s.Detect == nil {
		return false
	}
	for _, pattern := range s.Detect.URLPatterns {
		if re := compiled(pattern); re != nil {
			for _, url := range f.urls {
				if re.MatchString(url) {
					return true
				}
			}
		}
	}
	if len(f.clients) > 0 {
		names := map[string]bool{clientKey(s.ID[strings.LastIndex(s.ID, "/")+1:]): true}
		for _, c := range s.Detect.Clients {
			names[clientKey(c)] = true
		}
		for _, c := range f.clients {
			if names[c] {
				return true
			}
		}
	}
	for _, pattern := range s.Detect.CodePatterns {
		if re := compiled(pattern); re != nil && re.Match(f.text) {
			return true
		}
	}
	return false
}

// unknownClients are the clients a file creates that no registry service
// claims and that are not plainly outside infrastructure: a service Ambio
// does not know yet, said rather than guessed at.
func (d *detection) unknownClients(f *sourceFacts) []string {
	if f == nil || len(f.clients) == 0 {
		return nil
	}
	if d.knownClients == nil {
		d.knownClients = map[string]bool{}
		for _, s := range d.in.Registry.All() {
			if s.Detect == nil {
				continue
			}
			d.knownClients[clientKey(s.ID[strings.LastIndex(s.ID, "/")+1:])] = true
			for _, c := range s.Detect.Clients {
				d.knownClients[clientKey(c)] = true
			}
		}
	}
	seen := map[string]bool{}
	var out []string
	for _, c := range f.clients {
		if !d.knownClients[c] && !notInfrastructure[c] && !seen[c] {
			seen[c] = true
			out = append(out, c)
		}
	}
	sort.Strings(out)
	return out
}

// linkEnvReaders: a file that reads a service's own variable connects to it
// (celery_app.py reading RABBITMQ_URL talks to RabbitMQ) even when no SDK
// import says so. A file reading variables for three or more services is a
// config module, not a user of each.
func (d *detection) linkEnvReaders() {
	servicesByFile := map[string]map[string]bool{}
	type link struct {
		file, service, name string
		line                int
	}
	var links []link
	for _, req := range d.requirement {
		if req.Service == "" {
			continue
		}
		s, ok := d.in.Registry.Get(req.Service)
		if !ok || envMatchStrength(s, req.Name) < 2 {
			continue
		}
		for _, read := range d.envByName[req.Name] {
			if servicesByFile[read.FileID] == nil {
				servicesByFile[read.FileID] = map[string]bool{}
			}
			servicesByFile[read.FileID][req.Service] = true
			links = append(links, link{read.FileID, req.Service, req.Name, read.Line})
		}
	}
	seen := map[[2]string]bool{}
	for _, l := range links {
		if len(servicesByFile[l.file]) >= 3 || seen[[2]string{l.file, l.service}] {
			continue
		}
		seen[[2]string{l.file, l.service}] = true
		p := d.proposals[l.service]
		if p == nil {
			continue
		}
		connected := false
		for _, e := range p.Edges {
			connected = connected || e.FileID == l.file
		}
		if connected {
			continue
		}
		file := d.files[l.file]
		p.Edges = append(p.Edges, Edge{FileID: l.file, Kind: "USES",
			Evidence: ref(file.RelPath, l.line) + " (reads " + l.name + ")"})
	}
}
