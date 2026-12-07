import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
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

    // Standardized SSH secrets and graceful skip when unset
    expect(yml).toContain("secrets.DEPLOY_HOST");
    expect(yml).toContain("secrets.DEPLOY_SSH_KEY");
    expect(yml).toContain("secrets.DEPLOY_USER");
    expect(yml).toContain("enabled=false");
    expect(yml).toContain("steps.ssh_check.outputs.enabled == 'true'");

    // Reject legacy vendor-coupled secret names
    expect(yml).not.toContain("OCI_KYA_VM_HOST");
    expect(yml).not.toContain("OCI_VM_SSH_KEY");
    expect(yml).not.toContain("OCI_VM_USER");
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

    const secretPatterns: Array<{ name: string; regex: RegExp }> = [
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

    for (const filePath of filesToScan) {
      const content = fs.readFileSync(filePath, "utf8");
      for (const { name, regex } of secretPatterns) {
        expect(
          regex.test(content),
          `Found ${name} in ${path.relative(ROOT, filePath)}`,
        ).toBe(false);
      }
    }
  });
});
