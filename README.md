<p align="center">
  <img src="docs/readme/hero.jpg" alt="Carta — the intelligent interface between diner and kitchen" width="100%">
</p>

<p align="center">
  <a href="https://klvinlopez.github.io/carta/"><b>Website</b></a> ·
  <a href="https://klvinlopez.github.io/carta/marketing/video/carta-lanzamiento-16x9.mp4"><b>Launch film</b></a> ·
  <a href="https://klvinlopez.github.io/carta/marketing/video/carta-lanzamiento-9x16.mp4"><b>Vertical cut</b></a> ·
  <a href="https://klvinlopez.github.io/carta/prototipo/"><b>Live prototype</b></a> ·
  <a href="docs/mvp/README.md"><b>MVP design package</b></a>
</p>

# Carta

**Carta turns the restaurant QR menu into an interactive, social experience.** Diners scan the QR code on their table — no app, no sign-up — and see every dish in 3D on the table with augmented reality. Everyone at the table builds an order together, and the check gets paid without waiting for the bill. For restaurants, Carta is an operating system for the floor: live orders, a waiter app, a captain view and an analytics back-office.

> **Status (November 2026):** v1 is being built. Phase 0 (foundations) is done except the first live deploy: the API, database schema, test suite, CI and the portable Docker image are in place, and the Railway deployment is ready to switch on ([`deploy/README.md`](deploy/README.md)). v1 drops AR/3D, payments and diner accounts (see [`docs/plan/`](docs/plan/README.md)); the sections below describe the original MVP vision. See [Project status](#project-status).

## Watch the launch film

<a href="https://klvinlopez.github.io/carta/marketing/video/carta-lanzamiento-16x9.mp4">
  <img src="docs/readme/launch-film-preview.gif" alt="Launch film preview: the dish appears in AR on the table" width="100%">
</a>

A 25-second film in two cuts: [16:9 for YouTube and LinkedIn](https://klvinlopez.github.io/carta/marketing/video/carta-lanzamiento-16x9.mp4) and [9:16 for Reels and TikTok](https://klvinlopez.github.io/carta/marketing/video/carta-lanzamiento-9x16.mp4). The source and credits are in [`marketing/video/`](marketing/video/README.md).

## The problem

Menus went digital, but the experience never changed. The QR code on the table still opens a static PDF: long lists of options, no picture of the actual dish, no sense of portion size and no way to filter for allergies or diets. Friends pass one phone around to decide, and the restaurant learns nothing from any of it.

*Digitizing the menu didn't add value — it only changed the format.*

## How it works

<p align="center"><img src="docs/readme/how-it-works.jpg" alt="How it works: scan the table QR, see the dish in AR, order together, pay at the table" width="100%"></p>

## Three layers of adoption

Each layer removes a barrier before asking for anything:

| Layer | For | What it adds |
|---|---|---|
| **0 · Anonymous** | Anyone who scans the QR | A visual menu with 3D/AR previews, allergens and the chef's top 3. Zero friction. |
| **1 · Free account** | Diners at a shared table | A one-tap Google/Apple login that joins the table session: friends share dishes, each person keeps their own order, the waiter is called when everyone is ready, and past visits are saved. |
| **2 · Carta+** (MXN $29/month) | Regulars | AI recommendations, smart dietary filtering, cross-restaurant memory, priority reservations and no ads. Part of each subscription funds meals through partner NGOs. |

## The diner app

<p align="center"><img src="docs/readme/diner-app.jpg" alt="Diner app screens: welcome, dietary preferences, Carta+, menu, live order tracking, profile" width="100%"></p>

## For the restaurant

<p align="center"><img src="docs/readme/restaurant-team.jpg" alt="Waiter and captain screens" width="100%"></p>

Waiters own a **portable professional profile**: their ratings, reviews and experience travel with them from restaurant to restaurant, much like an Airbnb host's. Captains run the floor, the crew and device access. Owners manage everything from the back-office:

<p align="center"><img src="docs/readme/back-office.jpg" alt="Back-office: dashboard, orders, menu management and analytics" width="100%"></p>

## Design system

<p align="center"><img src="docs/readme/design-system.jpg" alt="Carta design system: palette and typography" width="100%"></p>

The creative north star is *"The Digital Sommelier"*: the warmth of a fine-dining room with the precision of augmented reality. Cream surfaces, wine-red actions and gold accents, set in DM Serif Display and DM Sans. The full specification is in [`docs/Carta_Design_System.md`](docs/Carta_Design_System.md). The [27 Google Stitch mockups](stitch/README.md) and the [35-screen interactive prototype](prototipo/README.md) both live in this repo, and you can [try the prototype live](https://klvinlopez.github.io/carta/prototipo/).

## Architecture (MVP)

> **v1 differs from this MVP sketch:** one Docker image (FastAPI serving the PWA) on Railway with PostgreSQL 16, Cloudflare in front and R2 for photos and backups; no Redis, no AR/3D, no payments. See [`docs/plan/02_Arquitectura_v1.md`](docs/plan/02_Arquitectura_v1.md) and ADR-015. The Cloud Run design below is kept for stage 2 in [`deploy/etapa2-gcp/`](deploy/etapa2-gcp/README.md).

The MVP is deliberately simple: one deployable API, a PWA that needs no install, and a 3D pipeline that never publishes without a human in the loop.

```mermaid
flowchart LR
  subgraph Clients
    PWA["Diner PWA<br/>model-viewer AR"]
    Floor["Floor view<br/>waiter tablet"]
    BO["Back-office<br/>web"]
  end
  API["Carta API<br/>FastAPI · async SQLAlchemy<br/>Cloud Run"]
  PG[("PostgreSQL 15<br/>Cloud SQL")]
  Redis[("Redis 7<br/>Memorystore")]
  GCS[("Cloud Storage + CDN<br/>photos · GLB / USDZ models")]
  Queue[("3D job queue<br/>Postgres table")]
  Worker["3D worker<br/>local image-to-3D model"]
  Auth["Firebase Auth<br/>optional login"]

  PWA -->|HTTPS JSON| API
  Floor -->|HTTPS JSON| API
  BO -->|"HTTPS JSON · approves 3D models"| API
  API --> PG
  API -->|cache · rate limit| Redis
  API --> GCS
  API -->|verifies token| Auth
  API -->|enqueues| Queue
  Worker -->|takes jobs| Queue
  Worker -->|draft models| GCS
  PWA -->|3D assets| GCS
```

Key decisions, each one documented as an [architecture decision record](docs/mvp/adr/README.md):

| Decision | Why |
|---|---|
| Modular monolith on Cloud Run | Ten pilot restaurants don't justify running many services; the package boundaries allow splitting later. |
| PWA for diners, not a native app | Nobody installs a 40 MB app to read a menu. AR runs through `<model-viewer>`, which hands off to Scene Viewer on Android and AR Quick Look on iOS. |
| Signed guest token, no account | Layer 0 must be frictionless; login is optional and comes later. |
| Polling with ETag every 3 s instead of WebSockets | Stateless, no sticky sessions, and it works on poor networks. |
| Local 3D generation plus human review | Keeps quality and cost under control. The design enforces this with a database constraint, so a model nobody approved can't be published. |
| GLB + USDZ with a weight budget | The minimum needed to cover native AR on both Android and iOS. |

**Stack:** Python 3.11 · FastAPI · SQLAlchemy 2 (async) · Alembic · PostgreSQL 15 · Redis 7 · Firebase Auth · Google Cloud (Cloud Run, Cloud SQL, Memorystore, Cloud Storage) · Terraform · GitHub Actions · PWA with `<model-viewer>`.

## Pilot goals

The MVP will be validated with 5–10 pilot restaurants in Mexico City. The pilot has to show three things: that the AR menu is usable without instructions, that it lifts the average ticket or menu exploration, and that restaurants want to keep it.

| Metric | Target |
|---|---|
| Scan rate (unique scans ÷ tables served) | ≥ 40% |
| AR activation (sessions that open a 3D model) | ≥ 60% |
| Order rate (sessions that confirm an order) | ≥ 25% |
| Average ticket vs. tables without Carta | ≥ +8% |
| Pilot restaurants still active after 6 weeks | ≥ 70% |

## Business model

- **Diners:** free layers supported by contextual ads, plus Carta+ at MXN $29/month or $249/year.
- **Restaurants:** a Pro tier (MXN $249/month) with advanced analytics, custom branding and POS integration, plus self-serve promotions that boost specific dishes.
- **3D artist marketplace:** restaurants hire verified 3D artists inside Carta, and Carta takes a 15–20% commission.
- **Social impact:** "Invitado Extra" routes part of every Carta+ subscription to partner NGOs that feed people in need. Post-meal leftover tracking helps restaurants cut food waste.

The market sizing, personas and competitive landscape are in [`docs/Carta_Market_Analysis.md`](docs/Carta_Market_Analysis.md), and the pitch deck is in [`docs/pitch/`](docs/pitch/Carta_Pitch_Deck.pdf).

## Project status

- [x] Product definition, market analysis and pitch deck — April 2026
- [x] 27 UI mockups in Google Stitch — April 2026
- [x] Interactive prototype: 35 screens and 4 roles (diner, waiter, captain, admin) — July 2026
- [x] MVP technical design package — August 2026: PRD with 24 user stories and 83 EARS acceptance criteria, technical design, 10 ADRs, data model, OpenAPI spec with 42 operations, 3D pipeline, and an implementation plan with 58 tasks, plus test and security strategies
- [x] Launch film in 16:9 and 9:16 — September 2026
- [x] v1 plan for multi-agent execution — November 2026: single-server architecture, PDF-to-menu onboarding, staff role with PIN, no AR/3D in v1 (photos first; 3D generated on-device comes in v2). See [`docs/plan/`](docs/plan/README.md) and ADR-011 to ADR-014
- [x] Phase 0, foundations (T-0.1 to T-0.6, T-0.8) — November 2026: toolchain and settings, database models and first migration with invariant triggers, routers per audience with a single error envelope and JSON logs, test infrastructure and CI on GitHub Actions, PWA skeleton (Vite + React + TypeScript), and one portable Docker image that serves the API and the PWA with security headers; cloud Claude Code sessions start ready to test (session hook installs dependencies and starts a local PostgreSQL) and carry `/desplegar` and `/carga` skills
- [ ] Phase 0, first deploy (T-0.7): repository side ready (`deploy.yml` deploys `v*` tags to Railway production and publishes the image to GHCR; click-by-click setup guide in [`deploy/railway/`](deploy/railway/README.md)); waiting for the Railway services and Cloudflare DNS to go live
- [ ] Build the rest of v1: restaurant and menu → diner → group order, tickets and staff → beta and pilot

## How it was built

<p align="center"><img src="docs/readme/process.jpg" alt="From idea to launch film: pitch deck, Stitch mockups, Claude Design prototype, launch film" width="100%"></p>

Carta is a solo project by Calvin ([@KlvinLopez](https://github.com/KlvinLopez)), who took it from idea to launch-ready design with AI tools:
- **Claude (Cowork):** ideation, research, the documentation set, the MVP technical plan and the backend skeleton.
- **Google Stitch:** the UI mockups.
- **Claude Design:** the interactive prototype.
- **Claude Code:** this repository and the launch film production.
- **HyperFrames:** the launch film, via the `/brag` skill.

## Run it locally

Requirements: [uv](https://docs.astral.sh/uv/) (installs Python 3.12 for you), Docker (for PostgreSQL 16) and Node 22 (frontend, from Phase 0 on).

```bash
cp .env.example .env            # defaults work with docker compose
uv sync                         # dependencies, into .venv
docker compose up -d            # PostgreSQL 16 (creates carta_db and carta_test)
uv run alembic upgrade head     # schema: migrations/versions/0001_base_v1.py
uv run uvicorn app.main:app --reload --port 8000

# Quality gate — must pass before every commit
uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest -q

# Frontend (PWA)
npm --prefix frontend ci && npm --prefix frontend test && npm --prefix frontend run build
```

The app answers on two addresses and tells them apart by the `Host` header ([ADR-023](docs/mvp/adr/ADR-023-panel-en-su-subdominio.md)): the menu and the staff app at `http://localhost:8000`, the owner's panel at `http://panel.localhost:8000` (browsers resolve `*.localhost` by themselves; for `curl`, send `-H 'Host: panel.localhost'`). Any other name, `127.0.0.1` included, only gets `/health` and `/ready`. A phone that opens the API by your laptop's IP gets a 404 for the same reason: put `DOMINIO=<that IP>` in `.env` (through the Vite server it already works).

### Development seed (`scripts/seed.py`)

```bash
uv run python scripts/seed.py   # La Ceiba: 4 categories, 22 dishes (18 with photo), 8 tables, 3 staff, 1 import ready to review
```

It goes through the real services (so hashes and invariants match production), is idempotent (deletes and recreates **only** the `la-ceiba` restaurant, the one physical delete allowed) and **refuses to run unless `ENTORNO=desarrollo`** (exit code 2, nothing touched). Photos come from `tests/fixtures/fotos/` into the local store (`ALMACEN_LOCAL_RUTA`, served at `/almacen` in development); the sample import uses `tests/fixtures/menus/la-ceiba.pdf` and the recorded model answer, without calling the API. It prints each table's QR URL and, once, the staff PIN.

- **Staff PIN (development only): `1234`** — the same for the 2 waiters and the captain, stored as an Argon2id hash like any other. Never use it anywhere else.
- **Confirming the sample import** from the panel requires setting a price for «Pescado zarandeado» (the PDF says «M.P.», so it arrives without one: that is INV-9 working, not a failure), and confirming it creates 20 more dishes (the menu repeats the seeded ones).
- **Operator:** the seed creates `usuario` + `operador_restaurante` for the fixed `firebase_uid` `dev-operador-la-ceiba`. To sign in as them you need an ID token for that uid: with your own Firebase project (`FIREBASE_PROJECT_ID`), sign in once and replace the uid of the seeded `usuario` with yours (`update usuario set firebase_uid = '<your uid>' where firebase_uid = 'dev-operador-la-ceiba'`); in tests, the test verifier accepts the token `prueba:dev-operador-la-ceiba`.

In a Claude Code cloud session there is nothing to do by hand: the `SessionStart` hook ([`.claude/hooks/session-start.sh`](.claude/hooks/session-start.sh)) runs `uv sync --frozen`, starts a local PostgreSQL 16 without Docker and exports `DATABASE_URL`, `DATABASE_URL_SYNC` and `TEST_DATABASE_URL`, so `uv run pytest -q` works from the first command.

## Deploy

Staging deploys itself from GitHub on every push to the tracked branch; production deploys on every `v*` tag through [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml). Step-by-step deploy, release and rollback instructions (in Spanish) are in [`deploy/README.md`](deploy/README.md).

The build plan, task by task, is in [`docs/plan/04_Fases_y_Tareas.md`](docs/plan/04_Fases_y_Tareas.md). Claude Code sessions start with `/tarea T-x.y` (see [`CLAUDE.md`](CLAUDE.md)).

## Repository map

| Path | What's inside |
|---|---|
| [`docs/Carta_Blueprint.md`](docs/Carta_Blueprint.md) | **Master product document** — scope version by version, exit criteria, business model, risks and open questions. Where the decisions live |
| [`docs/research/`](docs/research/) | Market research against primary Mexican sources (September 2026): the real competition, the measured market, the business model, payments and the Fintech Law |
| [`docs/mvp/`](docs/mvp/README.md) | MVP technical design package — **start here** to build |
| [`docs/`](docs/) | Product definition, diagrams, user stories, market analysis and design system |
| [`docs/pitch/`](docs/pitch/Carta_Pitch_Deck.pdf) | Pitch deck and branding |
| [`prototipo/`](prototipo/README.md) | Interactive prototype (Claude Design) |
| [`stitch/`](stitch/README.md) | 27 Google Stitch mockups (HTML + PNG) |
| [`marketing/video/`](marketing/video/README.md) | Launch films and their HyperFrames source |
| [`app/`](app/), [`migrations/`](migrations/), [`tests/`](tests/) | FastAPI backend skeleton — see the [backend guide](docs/BACKEND.md) |
| [`deploy/`](deploy/README.md), [`.github/workflows/`](.github/workflows/) | Deployment (Railway, backups, VM variant, stage-2 Terraform in `deploy/etapa2-gcp/`) and CI/CD |
| [`docs/archivo/wireframes/`](docs/archivo/wireframes/) | First interactive wireframes (React), superseded by the prototype |
| [`CLAUDE.md`](CLAUDE.md) | Build guardrails for Claude Code |

Most project documentation is written in Spanish, since the product targets Mexico and Latin America.

## License

© 2026 Calvin (KlvinLopez). **All rights reserved.** This repository is public as a portfolio showcase. No license is granted to use, copy, modify or distribute its code, designs or content. Third-party assets keep their own licenses: see [`marketing/video/README.md`](marketing/video/README.md) and the font licenses in [`prototipo/carta-assets/fonts/`](prototipo/carta-assets/fonts/).
