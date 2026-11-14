package infradetect

import (
	"bufio"
	"bytes"
	"encoding/json"
	"path"
	"regexp"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

// readHosting finds what runs the code and which part of the project each
// host runs (docs/INFRA.md, "Canvas placement"): the canvas draws hosts
// as frames around the systems they hold, nested the way they really are - a
// backend in a Docker image, on Fly.
//
// Every Dockerfile is its own container, named for its folder. A platform
// records the folders it runs as "hosts" contents; when it builds from a
// Dockerfile, the entry names that container ("via"), so the canvas nests the
// container inside the platform instead of placing both around the same code.
func (d *detection) readHosting() {
	containers := map[string]string{} // Dockerfile path → container key
	// What a Dockerfile builds: the context compose gives it, else its folder.
	// Variants beside one compose builds (Quarkus's src/main/docker holds
	// Dockerfile.jvm, .native, ...) build the same folder: one container.
	builds, serviceNames := d.composeBuilds()
	folderBuilds := map[string]string{}
	contextOwner := map[string]string{}
	var dockerfiles []string
	for file := range d.in.Config {
		name := path.Base(file)
		if name == "Dockerfile" || strings.HasPrefix(name, "Dockerfile.") {
			dockerfiles = append(dockerfiles, file)
		}
	}
	sort.Strings(dockerfiles)
	for _, dockerfile := range dockerfiles {
		if context, ok := builds[dockerfile]; ok {
			folderBuilds[path.Dir(dockerfile)] = context
			if contextOwner[context] == "" {
				contextOwner[context] = dockerfile
			}
		}
	}
	for _, file := range dockerfiles {
		name := path.Base(file)
		s, ok := d.in.Registry.Get("docker/docker")
		if !ok {
			continue
		}
		dir := path.Dir(file)
		hosted, built := builds[file]
		module, quarkus := strings.CutSuffix("/"+dir, "/src/main/docker")
		if quarkus && !built {
			// Quarkus generates src/main/docker/Dockerfile.jvm, .native, ...;
			// each builds the module the folder sits in.
			hosted, built = folderBuilds[dir]
			if !built {
				hosted, built = path.Clean(strings.TrimPrefix(module, "/")), true
			}
		}
		if !built {
			hosted = dir
		}
		instance := folderLabel(hosted)
		if !quarkus {
			switch {
			case built && contextOwner[hosted] != file:
				instance = file
			case !built && name != "Dockerfile":
				instance += "." + strings.TrimPrefix(name, "Dockerfile.")
			}
		}
		p := d.instance(s, instance)
		if p.Subtitle == instance {
			p.Subtitle = containerSubtitle(serviceNames[file], folderLabel(hosted), name)
		}
		p.Evidence = append(p.Evidence, Evidence{Signal: "config", Ref: file})
		if quarkus {
			addHostedPath(p, hosted, "", "", file)
		} else {
			d.readDockerSources(p, file, hosted, built)
		}
		containers[file] = proposalKey(p)
		d.readDockerfileImages(file)
	}
	d.linkKubernetesImages(containers)
	// The container a platform builds from: its named Dockerfile, else one
	// sitting in the folder it deploys.
	containerFor := func(dockerfile, dir string) string {
		if dockerfile != "" {
			if key, ok := containers[path.Clean(dockerfile)]; ok {
				return key
			}
		}
		return containers[path.Join(dir, "Dockerfile")]
	}
	host := func(service, file, dir, dockerfile string) {
		s, ok := d.in.Registry.Get(service)
		if !ok {
			return
		}
		p := d.proposal(s)
		p.Evidence = append(p.Evidence, Evidence{Signal: "config", Ref: file})
		addHostedPath(p, dir, "", containerFor(dockerfile, dir), file)
	}

	for _, file := range d.configFiles("fly.toml") {
		base := path.Dir(file)
		dockerfile := tomlValue(d.in.Config[file], "dockerfile")
		if dockerfile != "" {
			// fly.toml paths are relative to the file; a Dockerfile elsewhere
			// means that folder is what runs.
			dockerfile = path.Join(base, dockerfile)
			host("fly/platform", file, path.Dir(dockerfile), dockerfile)
		} else {
			host("fly/platform", file, base, "")
		}
	}
	for _, file := range d.configFiles("railway.json") {
		var config struct {
			Build struct {
				DockerfilePath string `json:"dockerfilePath"`
			} `json:"build"`
		}
		_ = json.Unmarshal(d.in.Config[file], &config)
		base := path.Dir(file)
		if config.Build.DockerfilePath != "" {
			dockerfile := path.Join(base, config.Build.DockerfilePath)
			host("railway/platform", file, path.Dir(dockerfile), dockerfile)
		} else {
			host("railway/platform", file, base, "")
		}
	}
	for _, file := range d.configFiles("railway.toml") {
		base := path.Dir(file)
		if dockerfile := tomlValue(d.in.Config[file], "dockerfilePath"); dockerfile != "" {
			dockerfile = path.Join(base, dockerfile)
			host("railway/platform", file, path.Dir(dockerfile), dockerfile)
		} else {
			host("railway/platform", file, base, "")
		}
	}
	for _, file := range d.configFiles("render.yaml") {
		dirs := yamlValues(d.in.Config[file], "rootDir")
		dockerfiles := yamlValues(d.in.Config[file], "dockerfilePath")
		if len(dirs) == 0 && len(dockerfiles) == 0 {
			host("render/platform", file, path.Dir(file), "")
		}
		for _, dir := range dirs {
			host("render/platform", file, path.Clean(dir), "")
		}
		for _, dockerfile := range dockerfiles {
			dockerfile = path.Clean(strings.TrimPrefix(dockerfile, "./"))
			host("render/platform", file, path.Dir(dockerfile), dockerfile)
		}
	}
	for _, file := range d.configFiles("netlify.toml") {
		base := path.Dir(file)
		if dir := tomlValue(d.in.Config[file], "base"); dir != "" {
			base = path.Join(base, dir)
		}
		host("netlify/platform", file, base, "")
	}
	// Vercel says which files it runs (RUNS_ON, from vercel.json functions);
	// the folder holding vercel.json is what it deploys.
	for _, file := range d.configFiles("vercel.json") {
		host("vercel/platform", file, path.Dir(file), "")
	}
}

func addHostedPath(p *Proposal, dir, file, via, config string) {
	detail := map[string]any{"config": config}
	name := folderLabel(dir)
	if file != "" {
		detail["file"] = file
		name = file
	} else {
		detail["dir"] = dir
	}
	if via != "" {
		detail["via"] = via
		for i := range p.Contents {
			existing := &p.Contents[i]
			if existing.Kind != "hosts" || existing.Name != name || existing.Detail["via"] == via {
				continue
			}
			if existing.Detail["via"] == nil {
				existing.Detail, existing.Evidence = detail, config
				return
			}
			name += " via " + strings.TrimPrefix(via, "docker/docker#")
			break
		}
	}
	addContent(p, "hosts", name, detail, config)
}

var dockerCopy = regexp.MustCompile(`(?mi)^[ \t]*(?:COPY|ADD)[ \t]+([^\r\n]+)`)
var dockerContinuation = regexp.MustCompile(`\\[ \t]*\r?\n[ \t]*`)

// COPY/ADD describe the source included in an image. A Compose context is
// authoritative. For a standalone Dockerfile, look up its ancestors when
// the literal sources resolve better there than beside the Dockerfile.
func (d *detection) readDockerSources(p *Proposal, file, context string, explicit bool) {
	var sources []string
	for _, match := range dockerCopy.FindAllStringSubmatch(dockerContinuation.ReplaceAllString(string(d.in.Config[file]), " "), -1) {
		args := strings.TrimSpace(match[1])
		for strings.HasPrefix(args, "--") {
			flag, rest, _ := strings.Cut(args, " ")
			args = strings.TrimSpace(rest)
			if strings.HasPrefix(flag, "--from=") {
				args = ""
				break
			}
		}
		var fields []string
		if strings.HasPrefix(args, "[") {
			if json.Unmarshal([]byte(args), &fields) != nil {
				continue
			}
		} else {
			fields = strings.Fields(args)
		}
		if len(fields) >= 2 {
			sources = append(sources, fields[:len(fields)-1]...)
		}
	}
	if len(sources) == 0 {
		addHostedPath(p, context, "", "", file)
		return
	}
	files, dirs := map[string]bool{}, map[string]bool{}
	sourceFiles := map[string]bool{}
	for _, f := range d.in.Files {
		files[f.RelPath] = true
		sourceFiles[f.RelPath] = true
	}
	for config := range d.in.Config {
		files[config] = true
	}
	for file := range files {
		for dir := path.Dir(file); !dirs[dir]; dir = path.Dir(dir) {
			dirs[dir] = true
			if dir == "." {
				break
			}
		}
	}
	var bestDirs, bestFiles []string
	bestScore := 0
	for base := context; ; base = path.Dir(base) {
		var matchedDirs, matchedFiles []string
		score := 0
		for _, src := range sources {
			if strings.ContainsAny(src, "$:\\") || strings.HasPrefix(src, "<<") {
				continue
			}
			target := path.Join(base, path.Clean("/" + src)[1:])
			switch {
			case dirs[target]:
				matchedDirs = append(matchedDirs, target)
			case files[target]:
				matchedFiles = append(matchedFiles, target)
			case strings.ContainsAny(src, "*?["):
				if dirs[path.Dir(target)] {
					// A manifest wildcard helps locate the build context.
					// It does not claim the rest of its directory.
					score++
				}
				continue
			default:
				continue
			}
			score++
		}
		if score > bestScore {
			bestScore, bestDirs, bestFiles = score, matchedDirs, matchedFiles
		}
		if explicit || base == "." {
			break
		}
	}
	for _, dir := range bestDirs {
		addHostedPath(p, dir, "", "", file)
	}
	for _, source := range bestFiles {
		if sourceFiles[source] && !WantsConfig(source) {
			addHostedPath(p, "", source, "", file)
		}
	}
}

// A workflow can deploy a build artifact. Walk back to its owning module
// when a prebuilt path contains no indexed source.
func (d *detection) readStaticWebAppWorkflow(p *Proposal, file string) {
	type step struct {
		Uses string
		With map[string]string
	}
	var workflow struct {
		Jobs map[string]struct{ Steps []step }
	}
	if yaml.Unmarshal(d.in.Config[file], &workflow) != nil {
		return
	}
	var jobs []string
	for job := range workflow.Jobs {
		jobs = append(jobs, job)
	}
	sort.Strings(jobs)
	for _, job := range jobs {
		for _, step := range workflow.Jobs[job].Steps {
			if !strings.HasPrefix(strings.ToLower(step.Uses), "azure/static-web-apps-deploy@") ||
				step.With["action"] == "close" {
				continue
			}
			for _, part := range []string{"app", "api"} {
				location := step.With[part+"_location"]
				if location == "" || strings.ContainsAny(location, "$:\\") {
					continue
				}
				dir := path.Clean(strings.TrimLeft(location, "/"))
				if dir == ".." || strings.HasPrefix(dir, "../") {
					continue
				}
				if strings.EqualFold(step.With["skip_"+part+"_build"], "true") {
					if !d.hasHostingSource(dir) {
						dir = d.sourceModule(path.Dir(dir))
					}
				}
				if dir != "" && d.hasHostingSource(dir) {
					addHostedPath(p, dir, "", "", file)
				}
			}
		}
	}
}

func (d *detection) hasHostingSource(dir string) bool {
	for _, f := range d.in.Files {
		if (dir == "." || strings.HasPrefix(f.RelPath, dir+"/")) && !isTestFile(f.RelPath) {
			return true
		}
	}
	return false
}

func (d *detection) sourceModule(dir string) string {
	for {
		for _, manifest := range []string{"package.json", "pom.xml", "build.gradle", "build.gradle.kts", "go.mod",
			"pyproject.toml", "requirements.txt", "Cargo.toml", "Gemfile", "composer.json"} {
			if _, ok := d.in.Config[path.Join(dir, manifest)]; ok && d.hasHostingSource(dir) {
				return dir
			}
		}
		if dir == "." {
			break
		}
		dir = path.Dir(dir)
	}
	return ""
}

// A Helm application chart shipped inside its matching source module is
// evidence of where the workload comes from, even when its image is templated.
// A shared chart directory or a chart with no workload leaves source unknown.
func (d *detection) hostHelmApplication(p *Proposal, file string) {
	var chart struct {
		Name string
		Type string
	}
	if yaml.Unmarshal(d.in.Config[file], &chart) != nil || chart.Name == "" || chart.Type == "library" {
		return
	}
	dir := path.Dir(file)
	module := d.sourceModule(path.Dir(dir))
	if module == "" || module == "." || path.Base(module) != chart.Name {
		return
	}
	for template, body := range d.in.Config {
		if !strings.HasPrefix(template, dir+"/templates/") {
			continue
		}
		if kind := k8sKind.FindSubmatch(body); kind != nil && string(kind[1]) != "Service" && string(kind[1]) != "Ingress" {
			addHostedPath(p, module, "", "", file)
			return
		}
	}
}

// A literal Kubernetes workload image can be traced to Compose's explicit
// image/build pair. Match the repository path (ignoring tag and digest).
func (d *detection) linkKubernetesImages(containers map[string]string) {
	p := d.proposals["kubernetes/kubernetes"]
	if p == nil || len(containers) == 0 {
		return
	}
	images := map[string]map[string]string{}
	for _, file := range d.composeFiles() {
		for _, service := range parseCompose(d.in.Config[file]) {
			image := imageRepository(service.image)
			dockerfile, dir := composeBuild(path.Dir(file), service)
			container := containers[dockerfile]
			if image == "" || container == "" {
				continue
			}
			if images[image] == nil {
				images[image] = map[string]string{}
			}
			images[image][container] = dir
		}
	}
	if len(images) == 0 {
		return
	}
	var manifests []string
	for file := range d.in.Config {
		if isKubernetesPath(file) {
			manifests = append(manifests, file)
		}
	}
	sort.Strings(manifests)
	for _, file := range manifests {
		for _, doc := range splitYAMLDocuments(d.in.Config[file]) {
			kind := k8sKind.FindSubmatch(doc.text)
			if kind == nil || string(kind[1]) == "Service" || string(kind[1]) == "Ingress" {
				continue
			}
			for _, match := range k8sImage.FindAllSubmatch(doc.text, -1) {
				owners := images[imageRepository(string(match[1]))]
				if len(owners) != 1 {
					continue
				}
				for container, dir := range owners {
					addHostedPath(p, dir, "", container, file)
				}
			}
		}
	}
}

func imageRepository(image string) string {
	image = strings.SplitN(image, "@", 2)[0]
	if tag := strings.LastIndex(image, ":"); tag > strings.LastIndex(image, "/") {
		image = image[:tag]
	}
	return image
}

var (
	dockerFrom = regexp.MustCompile(`(?mi)^\s*FROM\s+(?:--platform=\S+\s+)?([^\s]+)`)
	// System packages a Dockerfile installs that are a service, by name:
	// ROS distribution packages, the Foxglove bridge.
	dockerPackages = []struct {
		pattern *regexp.Regexp
		service string
	}{
		{regexp.MustCompile(`\bros-[a-z]+-foxglove-bridge\b`), "foxglove/foxglove"},
		{regexp.MustCompile(`\bros-(?:humble|iron|jazzy|kilted|rolling|galactic|foxy|noetic)-[a-z0-9-]+`), "ros/ros2"},
	}
)

// readDockerfileImages proposes what a Dockerfile builds on: a base image
// that is a service (FROM postgres, FROM ros:jazzy) and the service packages
// it installs. The container itself is readHosting's.
func (d *detection) readDockerfileImages(file string) {
	body := d.in.Config[file]
	for _, m := range dockerFrom.FindAllSubmatchIndex(body, -1) {
		image := strings.ToLower(string(body[m[2]:m[3]]))
		if at := strings.LastIndex(image, ":"); at > strings.LastIndex(image, "/") {
			image = image[:at]
		}
		image = strings.SplitN(image, "@", 2)[0]
		for _, known := range composeImages {
			if known.service != "" && known.pattern.MatchString(image) {
				d.declareID(known.service, file, lineAt(body, m[0]), "base image "+image)
				break
			}
		}
	}
	for _, pkg := range dockerPackages {
		if loc := pkg.pattern.FindIndex(body); loc != nil {
			d.declareID(pkg.service, file, lineAt(body, loc[0]), "installs "+string(body[loc[0]:loc[1]]))
		}
	}
}

// folderLabel names a folder for people: "api", or "app" for the root.
// containerSubtitle says which container this is: the compose service that
// builds it, else its folder, with the Dockerfile's variant ("backend (dev)"
// for Dockerfile.dev). Quarkus's Dockerfile.jvm and friends build the module
// and need no variant.
func containerSubtitle(service, folder, dockerfile string) string {
	if service != "" {
		return service
	}
	variant := strings.TrimPrefix(dockerfile, "Dockerfile.")
	if variant == dockerfile || variant == "jvm" || variant == "native" || variant == "native-micro" || variant == "legacy-jar" {
		return path.Base(folder)
	}
	return path.Base(folder) + " (" + variant + ")"
}

func folderLabel(dir string) string {
	if dir == "." || dir == "" {
		return "app"
	}
	return dir
}

var tomlLine = regexp.MustCompile(`^\s*([A-Za-z_]+)\s*=\s*"([^"]*)"`)

// tomlValue is the first string value for a key, in any table. Enough for the
// handful of keys hosting needs; not a TOML parser.
func tomlValue(body []byte, key string) string {
	scanner := bufio.NewScanner(bytes.NewReader(body))
	for scanner.Scan() {
		if m := tomlLine.FindStringSubmatch(scanner.Text()); m != nil && m[1] == key {
			return m[2]
		}
	}
	return ""
}

// yamlValues lists every scalar value of a key, at any depth.
func yamlValues(body []byte, key string) []string {
	var out []string
	pattern := regexp.MustCompile(`^\s*-?\s*` + regexp.QuoteMeta(key) + `:\s*["']?([^"'#\s]+)`)
	scanner := bufio.NewScanner(bytes.NewReader(body))
	for scanner.Scan() {
		if m := pattern.FindStringSubmatch(scanner.Text()); m != nil {
			out = append(out, m[1])
		}
	}
	return out
}
