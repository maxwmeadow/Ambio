package infradetect

import (
	"bufio"
	"bytes"
	"encoding/json"
	"path"
	"regexp"
	"strings"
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
	builds := d.composeBuilds()
	folderBuilds := map[string]string{}
	for dockerfile, context := range builds {
		folderBuilds[path.Dir(dockerfile)] = context
	}
	for file := range d.in.Config {
		name := path.Base(file)
		if name != "Dockerfile" && !strings.HasPrefix(name, "Dockerfile.") {
			continue
		}
		s, ok := d.in.Registry.Get("docker/docker")
		if !ok {
			continue
		}
		dir := path.Dir(file)
		hosted, built := builds[file]
		if !built {
			hosted, built = folderBuilds[dir]
		}
		if module, ok := strings.CutSuffix(dir, "src/main/docker"); !built && ok {
			// Quarkus generates src/main/docker/Dockerfile.jvm, .native, ...;
			// each builds the module the folder sits in.
			hosted, built = path.Clean(strings.TrimSuffix(module, "/")), true
			if module == "" {
				hosted = "."
			}
		}
		instance := folderLabel(dir)
		if built {
			instance = folderLabel(hosted)
		} else {
			hosted = dir
			if variant := strings.TrimPrefix(name, "Dockerfile."); variant != name {
				instance += "." + variant
			}
		}
		p := d.instance(s, instance)
		p.Evidence = append(p.Evidence, Evidence{Signal: "config", Ref: file})
		addContent(p, "hosts", folderLabel(hosted), map[string]any{"dir": hosted, "config": file}, file)
		containers[file] = proposalKey(p)
		d.readDockerfileImages(file)
	}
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
		detail := map[string]any{"dir": dir, "config": file}
		if via := containerFor(dockerfile, dir); via != "" {
			detail["via"] = via
		}
		p.Contents = append(p.Contents, Content{Kind: "hosts", Name: folderLabel(dir), Detail: detail, Evidence: file})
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
