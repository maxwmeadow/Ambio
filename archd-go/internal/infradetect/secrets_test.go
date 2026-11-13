package infradetect

import "testing"

func secretRequirement(result Result, name string) *Requirement {
	for i, r := range result.Requirements {
		if r.Kind == "secret" && r.Name == name {
			return &result.Requirements[i]
		}
	}
	return nil
}

func TestCodeReadingASecretNeedsItInTheStore(t *testing.T) {
	in := withSources(inputs(
		map[string]string{"cfg": "app/config.py", "kv": "web/secrets.ts"}, nil,
		map[string][]string{"cfg": {"boto3"}, "kv": {"@azure/keyvault-secrets"}}, nil,
	), map[string]string{
		"app/config.py": `import boto3
sm = boto3.client("secretsmanager")
db = sm.get_secret_value(SecretId="prod/db-password")
param = boto3.client("ssm").get_parameter(Name="/app/feature-flags")`,
		"web/secrets.ts": `const key = await client.getSecret("stripe-key")`,
	})
	result := Analyze(in)
	sm := find(result, "aws/secrets-manager")
	if sm == nil || !content(sm, "secret", "prod/db-password") || !edgeTo(sm, "READS", "cfg") {
		t.Fatalf("config.py reads prod/db-password from Secrets Manager: %+v", sm)
	}
	if r := secretRequirement(result, "prod/db-password"); r == nil || r.Service != "aws/secrets-manager" {
		t.Errorf("the project needs the secret in the store: %+v", result.Requirements)
	}
	if ps := find(result, "aws/parameter-store"); ps == nil || !content(ps, "secret", "/app/feature-flags") {
		t.Errorf("the SSM parameter: %+v", ps)
	}
	if kv := find(result, "azure/key-vault"); kv == nil || !content(kv, "secret", "stripe-key") {
		t.Errorf("the Key Vault secret: %+v", kv)
	}
}

func TestAHelmChartInjectingFromVaultDeclaresItAndItsSecrets(t *testing.T) {
	result := Analyze(inputs(nil, nil, nil, map[string]string{
		"chart/calc/templates/deployment.yaml": `apiVersion: apps/v1
kind: Deployment
metadata:
  name: calc
spec:
  template:
    metadata:
      annotations:
        vault.hashicorp.com/agent-inject-secret-db: "database/creds/rating"
    spec:
      initContainers:
        - name: vault-init-postgres
          env:
            - name: VAULT_ADDR
              value: https://{{ .Values.vaultAddr }}:8200`,
		"chart/calc/files/consul-template-postgres-config.hcl": `template {
  contents = "{{ with secret \"kv/data/rating/postgres\" }}{{ .Data.data.password }}{{ end }}"
}`,
		"chart/calc/files/approle/vault-postgres-rating-config.hcl": "{{`{{- with secret \"secret/`}}{{ .Values.platformENVConfig.env.vaultEnv }}{{`/rating-admin/unmanaged/postgres_db_username\" }}`}}",
	}))
	vault := find(result, "hashicorp/vault")
	if vault == nil {
		t.Fatalf("Vault is declared by the chart: %+v", result.Proposals)
	}
	for _, name := range []string{"database/creds/rating", "kv/data/rating/postgres", "secret/{vaultEnv}/rating-admin/unmanaged/postgres_db_username"} {
		if !content(vault, "secret", name) || secretRequirement(result, name) == nil {
			t.Errorf("%s is read from Vault: %+v", name, vault.Contents)
		}
	}
}

func TestAnEnvVariableAloneDoesNotProposeAStore(t *testing.T) {
	in := inputs(map[string]string{"app": "app.py"}, nil, nil, nil)
	in.EnvReads = []EnvRead{{FileID: "app", Name: "VAULT_TOKEN", Line: 1}}
	if result := Analyze(in); find(result, "hashicorp/vault") != nil {
		t.Errorf("configuration is not a store: %+v", result.Proposals)
	}
}
