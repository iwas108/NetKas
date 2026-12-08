# Greenhouse Edge Energy Adapter API — Implementation Plan (Focused Scope)

## 1. Objective & Single Job-to-Be-Done

Build a lightweight, vendor-neutral **Greenhouse Energy Adapter API** with live interactive **Swagger UI (`/docs`)** and a **single-screen visual demo (`public/index.html`)**.

* **Positioning (Complementing KasFlex):** Planning tools like **KasFlex** handle 24-hour, 1-hour-block planning using simulated greenhouse models (GreenLight-Gym2) and never switch real equipment. This API is the **standardised local execution boundary** that sits *underneath* planners and AI agents—enforcing live **15-minute** site import caps, data provenance, and human approval before any equipment setpoint changes.
* **Single Job-to-Be-Done:** Keep total greenhouse site import at or below the active 15-minute local grid cap (e.g., `500 kW`) while protecting fixed crop heating (`P1`), specifically when flexible loads (battery `P4`) restart after a congestion window.
* **Out of Scope for MVP:** Electricity export (`CHP / P2`) and physical pump/hardware breakdowns are excluded from this build to keep the demo tight for a 3-minute pitch, though the OpenAPI schema is designed to extend to them later.

### Core Safety & Architectural Principles

1. **Deterministic Rules Over AI:** All kW cap math, sensor freshness checks, provenance checks, and cap-expiration locks MUST be pure deterministic TypeScript functions—never LLM calls.
2. **Data Provenance & Simulation Lock (`data_origin`):** Every telemetry and grid-cap object MUST include `value`, `unit`, `timestamp`, `valid_until`, `source`, `is_stale`, and `data_origin` (`"measured" | "simulated" | "assumed"`).
   * Missing real data must **never** silently fall back to simulated data.
   * If any critical input (site meter `P9` or active grid cap) is `"simulated"` (e.g., `kasflex_greenlight_sim`) or `"assumed"`, the rule engine still calculates kW feasibility for testing, **but forces `execution_mode: "SIMULATION_ONLY"` and `dispatch_allowed: false`** (`SIMULATED_DATA_NO_DISPATCH`). Real hardware dispatch stays locked.
3. **Strict Role Separation (`X-Role` header):**
   * `ai_agent`: Read-only access + ability to submit *draft* proposals for validation. Attempting to approve or dispatch a schedule MUST return `403 Forbidden`.
   * `A1_crop_manager` and `A2_energy_manager`: Authorized to `APPROVE`, `HOLD`, or `ESCALATE` validated proposals (only when `dispatch_allowed: true`, or as a simulated dry-run when in `SIMULATION_ONLY`).
4. **Official Hackathon Identifiers:** Use exact actor/asset codes: `A1` (Crop manager), `A2` (Energy manager), `A4` (Congestion provider/CSP), `P1` (Crop heating), `P4` (Battery), `P7` (Base lights/pumps), `P9` (Site meter).

## 2. Tech Stack (Fastest & Safest Serverless Setup)

* **Runtime:** Cloudflare Workers (TypeScript)
* **Framework:** `hono`, `@hono/zod-openapi`, `@hono/swagger-ui`, `zod`
* **Persistence:** Cloudflare KV (`GREENHOUSE_KV` binding) with an automatic in-memory fallback if KV is not bound during local dev.
* **Frontend:** Static `public/index.html` served via Cloudflare Workers Static Assets (vanilla JS + Tailwind CSS via CDN—no frontend build step required).
* *Note for presentation:* Hosted on Cloudflare Workers so the jury can test `/docs` live, while the exact same lightweight code is designed to run on a local edge box at the farm.

## 3. Modular Folder Structure

Keep files small, clean, and strictly separated:

```text
greenhouse-edge-api/
├── wrangler.toml                 # Worker config, KV binding, assets = { directory = "./public" }
├── package.json                  # Scripts: dev, deploy, typecheck
├── tsconfig.json
├── src/
│   ├── index.ts                  # Main OpenAPIHono app, CORS, /docs Swagger UI, /openapi.json
│   ├── middleware/
│   │   └── auth.ts               # Extracts & validates X-Role header; enforces human-only approvals
│   ├── schemas/
│   │   ├── telemetry.ts          # Zod schemas for P1, P4, P7, P9 + data_origin & freshness metadata
│   │   ├── grid.ts               # Zod schemas for active 15-min import cap, source, data_origin, validity
│   │   └── decisions.ts          # Zod schemas for Proposal, RuleVerdict, Approval, AuditEntry
│   ├── engine/
│   │   ├── rules.ts              # Pure deterministic checks (cap math, missing cap, staleness, simulation lock)
│   │   └── presets.ts            # 4 focused presets for the single import-cap job
│   ├── storage/
│   │   ├── store.ts              # StateStore interface (getState, saveState, addAudit, getAudit)
│   │   └── kvStore.ts            # Cloudflare KV implementation + in-memory dev fallback
│   └── routes/
│       ├── site.ts               # GET /api/v1/site/state, GET /api/v1/grid/envelope
│       ├── proposals.ts          # POST /api/v1/proposals/validate, GET /api/v1/proposals
│       ├── approvals.ts          # POST /api/v1/approvals/:id, GET /api/v1/audit-log
│       ├── agent.ts              # GET /api/v1/agent/tools (MCP-style read/draft tool manifest)
│       └── demo.ts               # POST /api/v1/demo/scenario (switches active preset)
└── public/
    └── index.html                # Single-screen presenter dashboard calling /api/v1/*
```

## 4. API Endpoints Specification (OpenAPI / Swagger)

All routes under `/api/v1` must be registered with `@hono/zod-openapi` so they appear with full request/response schemas and example payloads in Swagger UI (`/docs`).

1. **`GET /docs`** & **`GET /openapi.json`**
   * Interactive Swagger UI and raw OpenAPI 3.1 JSON spec.
2. **`GET /api/v1/site/state`**
   * Returns current import readings: `P1` + `P7` (protected base crop heating & site loads in kW), `P4` (battery charge %, current charge kW, max charge kW), and `P9` (live net site meter import kW). Every block includes `timestamp`, `valid_until`, `source`, `is_stale`, and `data_origin` (`"measured" | "simulated" | "assumed"`).
3. **`GET /api/v1/grid/envelope`**
   * Returns the active 15-minute window (`window_start`, `window_end`), `import_cap_kw`, `site_contract_limit_kw` (`650 kW`), `source` (`CSP_A4` or `SITE_CONTRACT`), `data_origin`, and `is_missing_or_expired`.
4. **`POST /api/v1/proposals/validate`**
   * Allowed roles: `ai_agent`, `A1_crop_manager`, `A2_energy_manager`.
   * Input: `{ asset_id: "P4", action: "CHARGE", requested_kw: number, target_window: string, rationale: string }`.
   * Runs `src/engine/rules.ts` and saves the draft proposal with a unique `proposal_id`.
   * Output: `{ proposal_id, status: "ALLOW_FOR_APPROVAL" | "TRIM_REQUIRED" | "BLOCKED", execution_mode: "LIVE" | "SIMULATION_ONLY", dispatch_allowed: boolean, approved_max_kw: number, projected_site_kw: number, active_cap_kw: number | null, reason_codes: string[], plain_summary: string, suggested_escalation: string | null }`.
5. **`POST /api/v1/approvals/{proposal_id}`**
   * Allowed roles: **ONLY** `A1_crop_manager` or `A2_energy_manager`.
   * **CRITICAL:** If `X-Role: ai_agent`, immediately return `403 Forbidden` with `{ error: "HUMAN_APPROVAL_REQUIRED", message: "AI agents can only read state and draft proposals. Human sign-off (A1/A2) is required to dispatch." }`.
   * If `decision === "APPROVE"` on a proposal where `dispatch_allowed === false` (e.g., `SIMULATION_ONLY` or `BLOCKED`), return `409 Conflict` with `{ error: "DISPATCH_LOCKED", reason_codes }` so simulated or invalid data can never trigger real hardware dispatch.
   * Input: `{ decision: "APPROVE" | "HOLD" | "ESCALATE", note?: string }`.
   * Appends a timestamped record to the persistent audit log and updates site state if approved.
6. **`GET /api/v1/audit-log`**
   * Returns the chronological list of proposals, rule verdicts, blocked AI attempts, simulation locks, and human approvals.
7. **`GET /api/v1/agent/tools`**
   * Returns an MCP-compatible JSON manifest listing the exact read-only and draft tools exposed to external AI agents (such as KasFlex MCP or a custom agent): `read_site_state`, `read_grid_envelope`, `validate_draft_proposal`, `read_audit_log`, explicitly marking hardware write tools as `unavailable`.
8. **`POST /api/v1/demo/scenario`**
   * Input: `{ scenario_id: "IMPORT_RESTART_BREACH" | "MISSING_OR_EXPIRED_CAP" | "STALE_METER_READING" | "KASFLEX_SIMULATED_FEED" }`.
   * Resets the active site state and grid envelope in KV to the chosen preset and logs the switch.

## 5. Deterministic Rule Engine (`src/engine/rules.ts`) & Presets (`src/engine/presets.ts`)

Implement these four focused presets for the single import-cap job:

| Preset ID | Initial State Setup | Sample Proposal to Test | Expected Rule Verdict |
| :--- | :--- | :--- | :--- |
| **`IMPORT_RESTART_BREACH`** (Default) | Protected base crop/heating load (`P1`+`P7`) = `420 kW` (`measured`). Active `10:15–10:30` cap = `500 kW` (`CSP_A4`, `measured`). Battery `P4` timer requests `180 kW`. | `P4 CHARGE 180 kW` | **`TRIM_REQUIRED`** (`LIVE`, `dispatch_allowed: true` for trimmed rate): `420 + 180 = 600 kW > 500 kW`. Sets `approved_max_kw = 80`. Summary explains safe `80 kW` rate for `A2` approval. |
| **`MISSING_OR_EXPIRED_CAP`** | Base load = `420 kW` (`measured`). Active `10:15–10:30` cap has `is_missing_or_expired: true` (`import_cap_kw: null`). | `P4 CHARGE 180 kW` | **`BLOCKED`** (`CAP_MISSING`, `dispatch_allowed: false`). Sets `approved_max_kw = 0`. Suggests escalating to `A4` (Congestion Provider) to confirm the window cap. |
| **`STALE_METER_READING`** | Base load = `420 kW`. Active cap = `500 kW`, but `P9` site meter has `is_stale: true` (last update > 5 minutes ago). | `P4 CHARGE 80 kW` | **`BLOCKED`** (`DATA_STALE`, `dispatch_allowed: false`). Sets `approved_max_kw = 0`. Holds any power increase until fresh meter telemetry is verified. |
| **`KASFLEX_SIMULATED_FEED`** | Base load = `420 kW` from `kasflex_greenlight_sim` (`data_origin: "simulated"`). Active cap = `500 kW` (`data_origin: "assumed"`). | `P4 CHARGE 80 kW` | **`ALLOW_FOR_APPROVAL`** math-wise (`420 + 80 = 500 kW`), **BUT** sets `execution_mode: "SIMULATION_ONLY"`, `dispatch_allowed: false`, and reason code `SIMULATED_DATA_NO_DISPATCH`. Real hardware stays locked. |

## 6. Single-Screen Demo UI (`public/index.html`)

Build a crisp, clean single-page dashboard (Tailwind CDN) that calls the live API endpoints directly and fits on a projector without clutter:

* **Header:** Project title, active preset badge, `Execution Mode` pill (`LIVE` in green vs `SIMULATION_ONLY` in amber), **"Open Live Swagger UI (`/docs`)"** button, and **"View MCP Tool Manifest"** button.
* **Scenario Switcher Bar:** 4 one-click buttons for `IMPORT_RESTART_BREACH`, `MISSING_OR_EXPIRED_CAP`, `STALE_METER_READING`, and `KASFLEX_SIMULATED_FEED`.
* **Left Column (Live Site & Grid Status):** Visual bar comparing `Protected Crop Heat (420 kW) + Proposed Battery Load` against the `Active Import Cap (500 kW)`. Clear provenance & freshness badges showing `data_origin` (`measured` / `simulated` / `assumed`), `P9 Meter Freshness`, and `A4 Cap Validity`.
* **Right Column (Agent Proposal & Human Gate):**
  * **"Simulate AI Agent Draft"** button (calls `POST /api/v1/proposals/validate` with `X-Role: ai_agent`) showing the deterministic verdict, `dispatch_allowed` lock status, and plain-language summary.
  * **"Test AI Auto-Approve (Expect 403)"** button (calls `POST /api/v1/approvals/:id` with `X-Role: ai_agent`) to prove the `403 Forbidden` security guardrail live.
  * **Human Action Buttons (`X-Role: A2_energy_manager`):** **Approve Safe Rate** (triggers `409 Conflict` if `dispatch_allowed: false`), **Hold**, and **Escalate to Provider (A4)**.
* **Bottom Strip:** Live scrollable **Audit Log** fetched from `GET /api/v1/audit-log`.

## 7. Build & Deployment Steps for Cloudflare

1. Initialize dependencies: `npm install hono @hono/zod-openapi @hono/swagger-ui zod` and `npm install -D wrangler typescript @cloudflare/workers-types`.
2. Create KV namespace: `npx wrangler kv namespace create GREENHOUSE_KV` and paste the resulting `id` into `wrangler.toml`.
3. Test locally: `npx wrangler dev` — verify `/` (dashboard), `/docs` (Swagger UI), the `403` AI role guard, and the `409` simulated-data dispatch lock.
4. Deploy live: `npx wrangler deploy`.