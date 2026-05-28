## Architecture

Frontend → Vercel (https://systemcraft-ui-v2.vercel.app)
Backend API → Fly.io app: systemcraft-api (https://systemcraft-api.fly.dev)
Session infra → Fly Machines API: each user session creates a Fly app `sc-<session_id>` with Fly Machines inside
Scenario images → Fly Container Registry: `registry.fly.io/systemcraft-api:<image-tag>`

## Key files

| File | Purpose |
|------|---------|
| `backend/fly.toml` | Fly config for the API server |
| `backend/Dockerfile` | Builds the FastAPI backend (must run from project root) |
| `systemcraftUI-v2/vercel.json` | Vercel build config (rewrites for SPA routing) |
| `systemcraftUI-v2/.env.production` | VITE_API_URL=https://systemcraft-api.fly.dev |
| `infra/images/url_shortener/Dockerfile.base` | Monolith scenario image base |

## Fly secrets required on systemcraft-api

| Secret | Value / Source |
|--------|----------------|
| `SESSION_BACKEND` | `fly` |
| `FLY_API_TOKEN` | Org-level token from: `fly tokens create org -x 8760h` |
| `FLY_IMAGE_BASE` | `registry.fly.io/systemcraft-api` |
| `FLY_ORG` | `personal` |
| `FLY_REGION` | `iad` |
| `ANTHROPIC_API_KEY` | `sk-ant-...` (required for `/diagnose` Socratic chat) |

## Fly constraints / gotchas

- Must scale to 1 machine: `flyctl scale count 1 --app systemcraft-api` (sessions are in-memory)
- Scenario images must be built for `linux/amd64` (Fly runs amd64, local Mac is arm64)
- `term_service.py` must bind to `::` not `0.0.0.0` (Fly 6PN uses IPv6)
- Fly registry needs at least one deploy before you can `docker push` to it
- Docker login: use `flyctl auth token` output as password with username `x`
- `fly.toml` uses `[http_service]` not `[[http_service]]` (table, not array of tables)
- Build context must be project root, not `backend/` (Dockerfile copies `infra/`)

## Redeploy backend API (systemcraft-api)

From project root:

```bash
flyctl deploy --config backend/fly.toml --dockerfile backend/Dockerfile --app systemcraft-api
```

## Build and push a scenario image

1. Authenticate Docker with Fly:

   ```bash
   flyctl auth docker
   ```

2. Log in to the Fly registry:

   ```bash
   TOKEN=$(flyctl auth token 2>/dev/null | grep -v deprecated | head -1)
   echo "$TOKEN" | docker login registry.fly.io -u x --password-stdin
   ```

3. Build base image (if `Dockerfile.base` changed):

   ```bash
   docker buildx build --platform linux/amd64 \
     -f infra/images/url_shortener/Dockerfile.base \
     -t registry.fly.io/systemcraft-api:url-shortener-base --load .
   ```

4. Push base image:

   ```bash
   docker push registry.fly.io/systemcraft-api:url-shortener-base
   ```

5. Build state image and push:

   ```bash
   docker buildx build --platform linux/amd64 \
     -f <state-dockerfile> \
     -t registry.fly.io/systemcraft-api:url-shortener-latest --push .
   ```

   > State Dockerfile must use registry base image, not a local `sc/` image.

## Redeploy frontend (Vercel)

Vercel auto-deploys on push to `main`. For manual deploy:

```bash
vercel --prod
```

Run from `systemcraftUI-v2/`.

## Update Fly secrets

```bash
flyctl secrets set KEY=value --app systemcraft-api
```

## Check deployment status

```bash
flyctl status --app systemcraft-api
flyctl logs --app systemcraft-api
curl https://systemcraft-api.fly.dev/health
```

## Image naming convention

| Local image | Registry tag |
|-------------|--------------|
| `sc/url-shortener:latest` | `registry.fly.io/systemcraft-api:url-shortener-latest` |

Rules: `sc/` prefix stripped, `:` replaced with `-`, `FLY_IMAGE_BASE` prepended.
