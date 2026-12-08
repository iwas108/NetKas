# NetKas — Greenhouse Edge Energy Adapter API

Standardized local execution boundary for greenhouse energy management. Enforces 15-minute site import caps, data provenance locks (`measured` vs `simulated` / `assumed`), and human-only approval gates (`A1_crop_manager` / `A2_energy_manager`) underneath planning tools and AI agents.

## Live Deployment

- **Dashboard:** https://greenhouse-edge-api.aditya-kutri.workers.dev/
- **Swagger UI:** https://greenhouse-edge-api.aditya-kutri.workers.dev/docs
- **OpenAPI 3.1 Spec:** https://greenhouse-edge-api.aditya-kutri.workers.dev/openapi.json

## API Endpoints & Role Header (`X-Role`)

Allowed `X-Role` values: `ai_agent` (read-only + draft validation), `A1_crop_manager`, `A2_energy_manager`.

- `GET /docs` & `GET /openapi.json` — Interactive Swagger UI & OpenAPI 3.1.0 schema
- `GET /api/v1/site/state` — Live telemetry (`P1`, `P4`, `P7`, `P9`) with freshness and `data_origin`
- `GET /api/v1/grid/envelope` — Active 15-minute `A4` grid import cap & `650 kW` contract limit
- `POST /api/v1/proposals/validate` — Deterministic rule evaluation (`ai_agent`, `A1`, `A2`)
- `GET /api/v1/proposals` — Stored draft & decided proposals for the active scenario
- `POST /api/v1/approvals/{proposal_id}` — Human-only gate (`403` for `ai_agent`, `409` when `dispatch_allowed: false` or `DRY_RUN_ACK` outside `SIMULATION_ONLY`)
- `GET /api/v1/audit-log` — Persistent chronological audit trail
- `GET /api/v1/agent/tools` — MCP-compatible read/draft tool manifest
- `POST /api/v1/demo/scenario` — Switch between `IMPORT_RESTART_BREACH`, `MISSING_OR_EXPIRED_CAP`, `STALE_METER_READING`, and `KASFLEX_SIMULATED_FEED`

## Local Development

```bash
npm install
npm run typecheck
npm test
npm run dev
```

Deploy manually with:

```bash
npm run deploy
```

## GitHub Actions CI/CD

Push/PR to `main` runs `npm run typecheck` and `npm test` (`.github/workflows/deploy.yml`). Pushes to `main` automatically deploy to Cloudflare Workers when these repository secrets are configured under **Settings → Secrets and variables → Actions**:

- `CLOUDFLARE_API_TOKEN` (Cloudflare API token with **Workers Scripts: Edit**, **Workers KV Storage: Edit**, and **Account Settings: Read**)
- `CLOUDFLARE_ACCOUNT_ID`
