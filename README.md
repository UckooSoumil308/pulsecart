# PulseCart — OpsPilot Production Target Demo App

Standalone 3-service demo e-commerce application built to test every OpsPilot capability (`M1`–`M10`):
- **`api/`**: Node.js + Express Order API, `/health`, `/docker-health`, `/private-health` (Bearer auth), `/ops-webhook` (OpsPilot HMAC-SHA256 receiver verifying `${X-OpsPilot-Timestamp}.${rawBody}`), and gated `/chaos/*` fault triggers.
- **`worker/`**: Python 3.12 background heartbeat worker for multi-container monitoring and config-diff testing.
- **`web/`**: Static storefront served by Nginx locally (`:4173`) and deployable directly to Netlify.

## Quick Start (Local Docker Compose)

```powershell
Copy-Item .env.example .env
docker compose up -d --build
docker compose ps
node scripts/smoke.mjs
```

- Storefront: `http://localhost:4173`
- API Health: `http://localhost:4000/health`
- Private Health: `http://localhost:4000/private-health` (`Authorization: Bearer <PRIVATE_CHECK_TOKEN>`)
- Webhook Logs: `http://localhost:4000/ops-webhook/logs`

## OpsPilot Integration Notes
- When OpsPilot's `backend` runs inside Docker Compose, point local HTTP checks and webhooks at **`http://host.docker.internal:4000/...`** (with `ALLOW_PRIVATE_TARGETS=true` and `ALLOW_INSECURE_HTTP=true` temporarily enabled).
- Chaos endpoints require `ENABLE_CHAOS=true` AND header `x-chaos-key: <CHAOS_KEY>`:
  - `POST /chaos/fail` (`{"enabled": true|false}`)
  - `POST /chaos/slow` (`{"delay_ms": 8000}`)
  - `POST /chaos/unhealthy` (`{"enabled": true|false}`)
  - `POST /chaos/cpu` (`{"seconds": 150}`)
  - `POST /chaos/oom`
  - `POST /chaos/crash` (`{"exit_code": 1}`)
  - `POST /chaos/reset`

## Cloud Deployment (M8 Testing)
- **Render (`api/`):** Connect this repo using `render.yaml` (Docker runtime, `healthCheckPath: /health`, `ENABLE_CHAOS=false`).
- **Netlify (`web/`):** Connect this repo using `netlify.toml` (`base = "web"`, `publish = "."`).
- **Bad Deploy Simulation:** Run `.\scripts\simulate_bad_deploy.ps1 -Action break` (and `-Action revert` afterward). Never commits or pushes automatically.
