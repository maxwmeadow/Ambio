package infradetect

import "testing"

func hostsOf(p *Proposal) map[string]map[string]any {
	out := map[string]map[string]any{}
	for _, c := range p.Contents {
		if c.Kind == "hosts" {
			out[c.Name] = c.Detail
		}
	}
	return out
}

func TestEachDockerfileIsAContainerAndPlatformsNestThem(t *testing.T) {
	result := Analyze(inputs(nil, nil, nil, map[string]string{
		"api/Dockerfile":     "FROM node:20\n",
		"worker/Dockerfile":  "FROM python:3.12\n",
		"api/package.json":   `{"dependencies":{"stripe":"^17"}}`,
		"fly.toml":           "app = \"x\"\n[build]\n  dockerfile = \"api/Dockerfile\"\n",
		"worker/render.yaml": "services:\n  - type: worker\n    rootDir: worker\n",
	}))
	var containers []Proposal
	for _, p := range result.Proposals {
		if p.Service == "docker/docker" {
			containers = append(containers, p)
		}
	}
	if len(containers) != 2 {
		t.Fatalf("one container per Dockerfile: %+v", containers)
	}
	for _, c := range containers {
		if c.Name != "Docker" || c.Subtitle != c.Instance || len(hostsOf(&c)) != 1 {
			t.Errorf("a container is named for its folder and hosts it: %+v", c)
		}
	}
	fly := find(result, "fly/platform")
	if fly == nil {
		t.Fatal("fly.toml proposes Fly")
	}
	api := hostsOf(fly)["api"]
	if api == nil || api["via"] != "docker/docker#api" {
		t.Errorf("Fly runs the api folder through its Docker image: %+v", hostsOf(fly))
	}
	render := find(result, "render/platform")
	if render == nil || hostsOf(render)["worker"] == nil {
		t.Errorf("render.yaml's rootDir is what Render runs: %+v", render)
	}
	if stripe := find(result, "stripe/api"); stripe == nil || !stripe.DeclaredOnly || stripe.Evidence[0].Ref != "api/package.json" {
		t.Errorf("a manifest in a service folder is read: %+v", stripe)
	}
}

func TestDockerSourcesResolveAcrossBuildContexts(t *testing.T) {
	result := Analyze(inputs(map[string]string{
		"api": "api/src/server.ts", "worker": "worker/main.py", "render": "render/render.py",
		"render-test": "render/tests/test_render.py", "common": "shared/types.py",
	}, nil, nil, map[string]string{
		"compose.yml":       "services:\n  api:\n    build: ./api\n",
		"api/Dockerfile":    "FROM node\nCOPY . /app\n",
		"worker/Dockerfile": "FROM python\nCOPY [\"worker/\", \"/app\"]\nCOPY shared/ /shared\n",
		"render/Dockerfile": "FROM python\nCOPY --from=builder /artifacts /app\nCOPY render/render.py .\n",
	}))
	want := map[string][]string{"api": {"api"}, "worker": {"worker", "shared"}, "render": {"render/render.py"}}
	for _, p := range result.Proposals {
		if p.Service != "docker/docker" {
			continue
		}
		hosts := hostsOf(&p)
		expected := want[p.Instance]
		if len(hosts) != len(expected) {
			t.Errorf("%s: got %+v, want %v", p.Instance, hosts, expected)
		}
		for _, name := range expected {
			if hosts[name] == nil {
				t.Errorf("%s: missing %s", p.Instance, name)
			}
		}
		delete(want, p.Instance)
	}
	if len(want) != 0 {
		t.Fatalf("missing containers: %v", want)
	}
}

func TestStaticWebAppUsesUploadSourcesInsteadOfWorkflowLocation(t *testing.T) {
	result := Analyze(inputs(map[string]string{
		"web": "frontend/src/index.ts", "func": "functions/index.js", "server": "backend/server.js",
	}, nil, nil, map[string]string{
		"frontend/package.json": "{}",
		".github/workflows/deploy.yml": `jobs:
  deploy:
    steps:
      - uses: Azure/static-web-apps-deploy@v1
        with:
          action: upload
          app_location: frontend/dist
          api_location: functions
          skip_app_build: true
      - uses: Azure/static-web-apps-deploy@v1
        with:
          action: close
          app_location: backend
`,
	}))
	p := find(result, "azure/static-web-apps")
	if p == nil || !content(p, "hosts", "frontend") || !content(p, "hosts", "functions") || len(hostsOf(p)) != 2 {
		t.Fatalf("expected frontend and functions sources only: %+v", p)
	}
}

func TestKubernetesFindsLocalHelmModuleAndExplicitImageBuild(t *testing.T) {
	result := Analyze(inputs(map[string]string{
		"server": "apps/calculation/src/Server.java", "worker": "worker/main.py",
	}, nil, nil, map[string]string{
		"apps/calculation/pom.xml":                                     "<project/>",
		"apps/calculation/chart/calculation/Chart.yaml":                "name: calculation\ntype: application\n",
		"apps/calculation/chart/calculation/templates/deployment.yaml": "apiVersion: apps/v1\nkind: Deployment\nimage: {{ .Values.image }}\n",
		"worker/Dockerfile":                                            "FROM python\nCOPY . .\n",
		"compose.yml":                                                  "services:\n  worker:\n    build: ./worker\n    image: registry:5000/apps/worker:dev\n",
		"k8s/worker.yml":                                               "apiVersion: apps/v1\nkind: Deployment\ncontainers:\n- image: registry:5000/apps/worker:prod\n",
		"k8s/remote.yml":                                               "apiVersion: apps/v1\nkind: Deployment\ncontainers:\n- image: vendor/remote:prod\n",
	}))
	p := find(result, "kubernetes/kubernetes")
	if p == nil {
		t.Fatal("missing Kubernetes")
	}
	hosts := hostsOf(p)
	if hosts["apps/calculation"]["dir"] != "apps/calculation" ||
		hosts["worker"]["via"] != "docker/docker#worker" || len(hosts) != 2 {
		t.Fatalf("expected the source module and its sibling image build: %+v", hosts)
	}
}

// A container's subtitle says which one it is: the compose service that
// builds it, else its folder, with any Dockerfile variant.
func TestContainerSubtitles(t *testing.T) {
	for _, c := range []struct{ service, folder, dockerfile, want string }{
		{"rewards-frontend", "frontend", "Dockerfile", "rewards-frontend"},
		{"", "handoff2/calculation-service", "Dockerfile", "calculation-service"},
		{"", "backend", "Dockerfile.dev", "backend (dev)"},
		{"", "llm-manager", "Dockerfile.jvm", "llm-manager"},
		{"", "app", "Dockerfile", "app"},
	} {
		if got := containerSubtitle(c.service, c.folder, c.dockerfile); got != c.want {
			t.Errorf("containerSubtitle(%q, %q, %q) = %q, want %q", c.service, c.folder, c.dockerfile, got, c.want)
		}
	}
}
