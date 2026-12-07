# KYA Service — OCI Always-Free `VM.Standard.E2.1.Micro` Co-Hosted Deployment Runbook

This bundle deploys **KYA Service (`kya`)** alongside **`algo-bounty` (`gateway`)** on a dedicated second OCI Always-Free `VM.Standard.E2.1.Micro` instance (1 OCPU, 1 GB RAM + 2 GB swap) in **`us-ashburn-1`**.

> **Architecture Note (Option 2):**
> - **VM #1 (`157.151.148.61`)** remains dedicated to **`inkpanel`**.
> - **VM #2 (this runbook)** co-hosts `kya` and `algo-bounty` on a shared Docker bridge network (`services-net`) behind a single `caddy:2-alpine` TLS reverse proxy:
>   - `https://kya-service.duckdns.org` → `kya:3000` (`mem_limit: 192m`, `memswap_limit: 512m`)
>   - `https://algo-bounty.duckdns.org` → `gateway:8080` (`mem_limit: 320m`, internal `KYA_SERVICE_URL=http://kya:3000`)
>   - `caddy` (`mem_limit: 64m`) + `watchtower` (`mem_limit: 32m`)

Total hard memory limits leave comfortable headroom inside 1 GB RAM + 2 GB `/swapfile`.

---

## 1. Provision the OCI `VM.Standard.E2.1.Micro` Instance

### 1.1 Open OCI VCN Security List Ports
Ensure the target public subnet's OCI Security List allows ingress:
- `TCP/80` from `0.0.0.0/0` (HTTP / ACME HTTP-01 + HTTPS redirect)
- `TCP/443` from `0.0.0.0/0` (HTTPS TLS ingress)
- `TCP/22` restricted to your operator CIDR / GitHub Actions runner access

### 1.2 Launch VM #2 in `us-ashburn-1`
Replace `<COMPARTMENT_OCID>`, `<SUBNET_OCID>`, `<UBUNTU_IMAGE_OCID>`, and `~/.ssh/id_ed25519.pub` with your OCI tenancy values:

```bash
oci compute instance launch \
  --region us-ashburn-1 \
  --availability-domain "$(oci iam availability-domain list --region us-ashburn-1 --query 'data[0].name' --raw-output)" \
  --compartment-id "<COMPARTMENT_OCID>" \
  --shape "VM.Standard.E2.1.Micro" \
  --display-name "kya-algo-bounty-vm" \
  --image-id "<UBUNTU_IMAGE_OCID>" \
  --subnet-id "<SUBNET_OCID>" \
  --assign-public-ip true \
  --ssh-authorized-keys-file ~/.ssh/id_ed25519.pub \
  --user-data-file deploy/oci-e2-micro/cloud-init.yaml
```

Wait ~2 minutes after launch for `cloud-init.yaml` to finish provisioning `/swapfile` (2 GB), Docker Engine + Compose v2, UFW (`22`, `80`, `443`), OCI iptables rules, and `/opt/services`.

Verify on the VM:
```bash
ssh ubuntu@<VM_PUBLIC_IP> "free -h && docker compose version && sudo ufw status"
```

---

## 2. Configure `/opt/services` and Shared Supabase Project

Copy the compose bundle onto the VM:
```bash
scp deploy/oci-e2-micro/docker-compose.yml deploy/oci-e2-micro/Caddyfile deploy/oci-e2-micro/.env.kya.example ubuntu@<VM_PUBLIC_IP>:/opt/services/
```

Create `/opt/services/.env.kya` on the VM (never commit this file):
```bash
ssh ubuntu@<VM_PUBLIC_IP>
cd /opt/services
cp .env.kya.example .env.kya
chmod 600 .env.kya
nano .env.kya
```

### Shared Supabase Project (`kya` + `algo-bounty`)
Both `kya` and `algo-bounty` can share the same Supabase project:
- Set `SUPABASE_URL` to your shared Supabase project URL.
- Set `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_KEY` if matching `algo-bounty` conventions).
- `docker-compose.yml` supports `SUPABASE_SERVICE_ROLE_KEY=${SUPABASE_SERVICE_ROLE_KEY:-${SUPABASE_KEY:-}}`. If you provide `SUPABASE_KEY` without `SUPABASE_SERVICE_ROLE_KEY`, pass `--env-file .env.kya` (or mirror `SUPABASE_URL` / `SUPABASE_KEY` into `/opt/services/.env`) so Compose interpolation resolves it cleanly.
- Set `KYA_PRIVATE_KEY`, `KYA_KEY_ID`, `KYA_API_KEY`, `KYA_ADMIN_API_KEY`, and `KYA_TREASURY_ADDRESS` / `ESCROW_ADDRESS` (`src/app.ts` `checkProductionGuards` requires `NODE_ENV=production` to have `KYA_PRIVATE_KEY`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY`).

Start the stack:
```bash
cd /opt/services
docker compose --env-file .env.kya up -d
```

---

## 3. DuckDNS Cron Setup (No Tokens in Repo)

Store your DuckDNS token in a root/owner-only file `/opt/services/.env.duckdns` on the VM (`chmod 600`):
```bash
cat <<'EOF' > /opt/services/.env.duckdns
DUCKDNS_TOKEN=<your-duckdns-token>
EOF
chmod 600 /opt/services/.env.duckdns
```

Add a 5-minute cron job (`crontab -e` as `ubuntu`) to update both `kya-service` and `algo-bounty` subdomains:
```cron
*/5 * * * * . /opt/services/.env.duckdns && curl -fsS "https://www.duckdns.org/update?domains=kya-service,algo-bounty&token=${DUCKDNS_TOKEN}&ip=" >/dev/null 2>&1
```

---

## 4. GitHub Actions Secrets & Variables

`.github/workflows/deploy.yml` uses standardized secret names so SSH deployment stays decoupled from any specific cloud vendor:

| Type | Name | Required | Notes |
| --- | --- | --- | --- |
| Secret | `DEPLOY_HOST` | For auto-deploy | Public IP or DNS of VM #2 |
| Secret | `DEPLOY_SSH_KEY` | For auto-deploy | Private Ed25519 key matching `ubuntu` authorized keys |
| Secret | `DEPLOY_USER` | Optional | Defaults to `ubuntu` when unset |
| Secret | `DUCKDNS_TOKEN` | Operational | Existing repo secret for DuckDNS updates |
| Variable | `DEPLOY_PAUSED` | Optional | Set to `true` as an emergency deploy killswitch |

> **Existing Repo Secrets:** `DUCKDNS_TOKEN`, `DUCKDNS_SUBDOMAIN`, `ESCROW_ADDRESS`, `KYA_TREASURY_ADDRESS`, `SUPABASE_URL`, and `SUPABASE_KEY` are already configured in repository settings. If `DEPLOY_HOST` or `DEPLOY_SSH_KEY` are unset, the `deploy` job emits a notice and skips SSH deployment cleanly after pushing the GHCR image.

---

## 5. Verification & Rollback

### Verify Deployment
```bash
# Public HTTPS health endpoint (returns HTTP 200 when healthy, 503 when degraded)
curl -sf https://kya-service.duckdns.org/health | jq .

# Or check internal container health directly on VM #2
ssh ubuntu@<VM_PUBLIC_IP> "cd /opt/services && docker compose ps && docker compose exec -T kya wget -qO- http://127.0.0.1:3000/api/v1/health"
```

### Rollback to a Previous SHA Tag
Every `main` build pushes an immutable `sha-<7char>` tag to `ghcr.io/icanbenchurcat/kya`:
```bash
ssh ubuntu@<VM_PUBLIC_IP>
cd /opt/services
PREV_TAG="sha-<previous-7char-sha>"
docker pull "ghcr.io/icanbenchurcat/kya:${PREV_TAG}"
docker tag "ghcr.io/icanbenchurcat/kya:${PREV_TAG}" "ghcr.io/icanbenchurcat/kya:latest"
KYA_IMAGE="ghcr.io/icanbenchurcat/kya:${PREV_TAG}" docker compose up -d --no-deps kya
```
