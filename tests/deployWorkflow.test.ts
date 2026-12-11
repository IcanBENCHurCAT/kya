import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

const SECRET_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  {
    name: "UUID token (e.g. DuckDNS token)",
    regex:
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  },
  {
    name: "PEM private key block",
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  },
  {
    name: "JWT token",
    regex: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  },
  {
    name: "Supabase secret key",
    regex: /sb_secret_[A-Za-z0-9_-]+/,
  },
];

function expectNoHardcodedSecrets(filesToScan: string[]): void {
  for (const filePath of filesToScan) {
    const content = fs.readFileSync(filePath, "utf8");
    for (const { name, regex } of SECRET_PATTERNS) {
      expect(
        regex.test(content),
        `Found ${name} in ${path.relative(ROOT, filePath)}`,
      ).toBe(false);
    }
  }
}

describe("OCI E2.1.Micro GHCR Deploy Workflow & Stack Bundle", () => {
  it("configures .github/workflows/deploy.yml with GHCR, stale-commit guard, and standardized SSH secrets", () => {
    const deployPath = path.join(ROOT, ".github/workflows/deploy.yml");
    expect(fs.existsSync(deployPath)).toBe(true);

    const yml = readRepoFile(".github/workflows/deploy.yml");

    // Triggers and permissions
    expect(yml).toMatch(/\bpush:\s*\n\s*branches:\s*\[\s*main\s*\]/);
    expect(yml).toContain("workflow_dispatch:");
    expect(yml).toContain("contents: read");
    expect(yml).toContain("packages: write");

    // GHCR registry and lowercase image name
    expect(yml).toContain("ghcr.io");
    expect(yml).toContain("icanbenchurcat/kya");
    expect(yml).toContain("linux/amd64");

    // Stale-commit guard
    expect(yml).toContain("git ls-remote origin refs/heads/main");

    // Standardized SSH secrets and graceful skip with warning when unset
    expect(yml).toContain("secrets.DEPLOY_HOST");
    expect(yml).toContain("secrets.DEPLOY_SSH_KEY");
    expect(yml).toContain("secrets.DEPLOY_USER");
    expect(yml).toContain("enabled=false");
    expect(yml).toContain("steps.ssh_check.outputs.enabled == 'true'");
    expect(yml).toContain("::warning::SSH deployment skipped");
    expect(yml).not.toContain("::notice::DEPLOY_HOST");

    // Reject legacy vendor-coupled secret names
    expect(yml).not.toContain("OCI_KYA_VM_HOST");
    expect(yml).not.toContain("OCI_VM_SSH_KEY");
    expect(yml).not.toContain("OCI_VM_USER");
  });

  it("defaults deploy/oci-e2-micro/.env.kya.example to Algorand TestNet endpoints", () => {
    const envExample = readRepoFile("deploy/oci-e2-micro/.env.kya.example");

    expect(envExample).toContain(
      "ALGORAND_NETWORK_URL=https://testnet-api.algonode.cloud",
    );
    expect(envExample).toContain(
      "ALGORAND_INDEXER_URL=https://testnet-idx.algonode.cloud",
    );
  });

  it("configures deploy/oci-e2-micro/docker-compose.yml with E2.1.Micro memory limits and Supabase fallback", () => {
    const compose = readRepoFile("deploy/oci-e2-micro/docker-compose.yml");

    expect(compose).toMatch(/^\s*kya:\s*[\s\S]*?mem_limit:\s*192m/m);
    expect(compose).toMatch(/^\s*caddy:\s*[\s\S]*?mem_limit:\s*64m/m);
    expect(compose).toMatch(/^\s*watchtower:\s*[\s\S]*?mem_limit:\s*32m/m);
    expect(compose).toContain(":/app/data");
    expect(compose).toContain(
      "SUPABASE_SERVICE_ROLE_KEY=${SUPABASE_SERVICE_ROLE_KEY:-${SUPABASE_KEY:-}}",
    );
  });

  it("configures deploy/oci-e2-micro/Caddyfile with admin off and reverse_proxy kya:3000", () => {
    const caddyfile = readRepoFile("deploy/oci-e2-micro/Caddyfile");

    expect(caddyfile).toContain("admin off");
    expect(caddyfile).toContain("kya-service.duckdns.org");
    expect(caddyfile).toContain("reverse_proxy kya:3000");
  });

  it("configures deploy/oci-e2-micro/cloud-init.yaml with swap, Docker, UFW, and /opt/services", () => {
    const cloudInit = readRepoFile("deploy/oci-e2-micro/cloud-init.yaml");

    expect(cloudInit.startsWith("#cloud-config")).toBe(true);
    expect(cloudInit).toContain("/swapfile");
    expect(cloudInit).toContain("docker");
    expect(cloudInit).toContain("ufw");
    expect(cloudInit).toContain("22/tcp");
    expect(cloudInit).toContain("80/tcp");
    expect(cloudInit).toContain("443/tcp");
    expect(cloudInit).toContain("/opt/services");
  });

  it("runs Dockerfile as non-root USER appuser", () => {
    const dockerfile = readRepoFile("Dockerfile");
    expect(dockerfile).toMatch(/^\s*USER\s+appuser\s*$/m);
  });

  it("contains zero hardcoded secrets or tokens in deploy workflow and oci-e2-micro bundle", () => {
    const bundleDir = path.join(ROOT, "deploy/oci-e2-micro");
    const filesToScan = [
      path.join(ROOT, ".github/workflows/deploy.yml"),
      ...fs
        .readdirSync(bundleDir)
        .map((entry) => path.join(bundleDir, entry))
        .filter((fullPath) => fs.statSync(fullPath).isFile()),
    ];

    expectNoHardcodedSecrets(filesToScan);
  });
});

describe("OCI Terraform Deployment Security & Secret Wiring (#318)", () => {
  it("enforces immutable var.container_image without boot-time git clone", () => {
    const tf = readRepoFile("terraform/main.tf");

    expect(tf).toContain("image_url    = var.container_image");
    expect(tf).toContain('!endswith(var.container_image, ":latest")');
    expect(tf).not.toContain("git clone");
    expect(tf).not.toContain("node:20-alpine");
  });

  it("declares and wires KYA_PRIVATE_KEY, KYA_API_KEY, and KYA_ADMIN_API_KEY", () => {
    const tf = readRepoFile("terraform/main.tf");

    expect(tf).toMatch(/variable\s+"kya_private_key"\s*\{[\s\S]*?sensitive\s*=\s*true/);
    expect(tf).toMatch(/variable\s+"kya_api_key"\s*\{[\s\S]*?sensitive\s*=\s*true/);
    expect(tf).toMatch(/variable\s+"kya_admin_api_key"\s*\{[\s\S]*?sensitive\s*=\s*true/);
    expect(tf).toContain('"KYA_PRIVATE_KEY"          = var.kya_private_key');
    expect(tf).toContain('"KYA_API_KEY"              = var.kya_api_key');
    expect(tf).toContain('"KYA_ADMIN_API_KEY"        = var.kya_admin_api_key');
  });

  it("restricts ingress and configures conditional HTTPS 443 listener", () => {
    const tf = readRepoFile("terraform/main.tf");

    expect(tf).toMatch(/variable\s+"admin_cidr"\s*\{[\s\S]*?var\.admin_cidr\s*!=\s*"0\.0\.0\.0\/0"/);
    expect(tf).toContain("source   = var.admin_cidr");
    expect(tf).toContain('source   = "10.1.0.0/16"');
    expect(tf).not.toContain("4021");
    expect(tf).toMatch(/resource\s+"oci_load_balancer_listener"\s+"kya_listener_https"\s*\{[\s\S]*?count\s*=\s*var\.tls_certificate_name\s*!=\s*""\s*\?\s*1\s*:\s*0[\s\S]*?port\s*=\s*443/);
  });

  it("provides placeholder-only terraform.tfvars.example entries without hardcoded secrets", () => {
    const tfvars = readRepoFile("terraform/terraform.tfvars.example");

    expect(tfvars).toContain("container_image");
    expect(tfvars).toContain("admin_cidr");
    expect(tfvars).not.toMatch(/admin_cidr\s*=\s*"0\.0\.0\.0\/0"/);
    expect(tfvars).toContain("tls_certificate_name");
    expect(tfvars).toContain("kya_private_key");
    expect(tfvars).toContain("kya_api_key");
    expect(tfvars).toContain("kya_admin_api_key");

    expectNoHardcodedSecrets([
      path.join(ROOT, "terraform/main.tf"),
      path.join(ROOT, "terraform/terraform.tfvars.example"),
    ]);
  });

  it("allows manual multi-arch OCIR builds without :latest tags in ci.yml", () => {
    const ciYml = readRepoFile(".github/workflows/ci.yml");

    expect(ciYml).toContain("workflow_dispatch:");
    expect(ciYml).toMatch(/build-multiarch-docker:[\s\S]*?if:\s*github\.event_name\s*==\s*'workflow_dispatch'/);
    expect(ciYml).not.toContain(":latest");
    expect(ciYml).not.toContain("pending LLC formation");
    expect(ciYml).toContain(
      "GHCR (.github/workflows/deploy.yml) is the active deploy registry",
    );
  });
});
