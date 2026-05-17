# UI / UX

The live demo is at `systemcraft_demo.html` (open in a browser). This document describes the design intent and component behavior — not just what it looks like, but why it is laid out this way.

---

## Overall Layout

```
┌─────────────────────────────────────────────────────────────────────────┐
│  Header: scenario name + tier badge + traffic dial + session timer      │
├───────────────────────────┬─────────────────────────────────────────────┤
│                           │                                             │
│   Architecture Diagram    │         Metrics Panel                       │
│   (React Flow)            │         (Recharts, live SSE)                │
│                           │                                             │
│   Click any node →        │   Latency p99, Error rate, Throughput       │
│   opens Internals window  │   Redis hit ratio, DB connections           │
│                           │                                             │
├───────────────────────────┴─────────────────────────────────────────────┤
│  Terminal Panel (xterm.js)           │  Code Panel (Monaco)             │
│  Tabs: postgres | redis | app-logs   │  Full file + TODO signposts       │
│                                      │  Apply button                    │
├──────────────────────────────────────┴──────────────────────────────────┤
│  Chat / Socratic Loop                │  KB Sidebar (concept-first only)  │
│  Input + conversation history        │  Markdown article renders inline  │
└──────────────────────────────────────┴──────────────────────────────────┘
```

On concept-first entry (`/concept/[slug]`), the KB sidebar is open by default alongside the simulator. On scenario-first entry (`/scenario/[name]`), it is collapsed by default.

---

## Entry Points

### Concept Catalog (`/`)

Landing page. Grid of 30+ learnable concepts grouped by category.

**Layout:** Cards in a masonry/grid layout. Each card shows:
- Concept name ("Thundering Herd")
- One-line description ("What happens when all cache keys expire simultaneously")
- Category chip (Caching / Databases / Write Scaling / etc.)
- "Start" button → navigates to `/concept/[slug]`

**Concept groups:**
- Caching: cache-aside, thundering-herd, hot-key, cdn-caching
- Databases: connection-pool-exhaustion, b-tree-indexing, lsm-tree, read-replicas
- Write Scaling: async-queues, backpressure, fan-out-on-write
- Rate Limiting: token-bucket, sliding-window, distributed-rate-limiting
- Storage: presigned-urls, multipart-upload
- Stream Processing: kafka-partitions, at-least-once-delivery, offset-management
- Search: inverted-index, relevance-scoring, index-refresh-lag
- Consistency: two-phase-commit, saga-pattern, idempotency-keys

---

### Concept-First Simulator (`/concept/[slug]`)

1. Reads `concept_catalog.json` to find `{scenario, state, kb_file}`
2. Calls `POST /session/create` with `{scenario, boot_state: state}`
3. Renders simulator + KB sidebar side-by-side
4. KB sidebar opens the mapped article automatically
5. Socratic loop starts with `concept_target` set from catalog

---

### Scenario-First Simulator (`/scenario/[name]`)

1. Calls `POST /session/create` with `{scenario}` (defaults to `state0_baseline`)
2. Renders simulator, KB sidebar collapsed
3. Socratic loop starts with no pre-set `concept_target`

---

## Header Bar

- **Scenario name + current tier** — "URL Shortener / Tier 1: Cache Layer"
- **Traffic dial** — slider from 0 to max_vus; dragging updates `POST /session/{id}/traffic`. Causes visible metric changes within 2–3 seconds.
- **Session timer** — countdown from 45:00. When it reaches 0, session is torn down with a warning modal 2 minutes before.
- **Tier badge** — earned badge for the last completed tier. Clicking shows the scorecard.

---

## Architecture Diagram (React Flow)

The diagram is the primary navigation surface. It is not decorative.

**Initial state (state0_baseline):**
```
[Client] → [App Server] → [Postgres]
```

**After the user adds cache (state1_cache):**
```
[Client] → [App Server] → [Redis]
                       ↘ [Postgres]  (miss path)
```

**Behavior:**
- Nodes pulse red/orange/green based on live metrics (red = degraded, green = healthy)
- Clicking a node opens the Internals window for that service
- New nodes appear when the user transitions to a new state
- The diagram reflects what the user has built, not a pre-drawn target architecture

**Why the diagram builds itself:** The user should feel like they are designing the system under pressure, not filling in a pre-drawn answer. The architecture emerges from their decisions.

---

## Metrics Panel (Recharts, live SSE)

Live time-series charts, updated every 2 seconds via SSE stream.

**Charts shown per scenario (url_shortener example):**
- p99 latency (ms) — line chart, threshold line at 500ms
- Error rate (%) — bar chart, threshold line at 1%
- Throughput (req/s) — line chart
- DB active connections — line chart, threshold line at max_connections
- Redis hit ratio (%) — line chart (shown after state1)

**Color coding:**
- Green: healthy (below threshold)
- Orange: warning (approaching threshold)
- Red: degraded (above threshold)

**Design rule:** Metrics are the "tell" that something is wrong. They should turn red visibly and dramatically when failure starts — not subtly. The user needs to feel urgency.

---

## Internals Windows

Opened by clicking a node in the architecture diagram. Modal or slide-in panel.

### Postgres Internals

```
CONNECTION POOL
████████████████████░░  98/100 connections

ACTIVE QUERIES
SELECT url FROM urls WHERE short_code = ?
→ 47 waiting  |  53 running  |  avg: 847ms

INDEX USAGE
short_code_idx: 99.2% hit rate
Rows scanned per query: 1
```

### Redis Internals

```
KEYSPACE (Live)
abc123 → "google.com"     TTL: 4m 12s
xyz789 → "github.com"     TTL: 2m 04s

COMMANDS/SEC
41,203 GET  |  3,012 SET

HIT RATIO  ██████████████░░  91%
MEMORY     234MB / 512MB
```

### Cassandra Internals

```
WRITE PIPELINE
Commit log:  ████ sequential writes
Memtable:    ███████░░░  71% full → flush in ~2min
SSTables:    4 files → compaction triggered
Compaction:  ██░░░░░░░░  I/O spike in progress
```

### Kafka Internals

```
CONSUMER GROUP: analytics-consumer
  partition-0: offset 1,204,388 / lag 12,403
  partition-1: offset 1,198,201 / lag 9,870
  partition-2: offset 1,201,003 / lag 11,204

THROUGHPUT
Produce: 48,203 msg/s   Consume: 35,800 msg/s
```

---

## Terminal Panel (xterm.js)

Full read-write interactive shell at the bottom of the simulator. Tabbed per service.

**Tabs (url_shortener):**
- `postgres` → `psql -U postgres` inside the Postgres container
- `redis` → `redis-cli` inside the Redis container
- `app-logs` → `docker logs -f` of the app container

**Cheatsheet panel:** Collapsible panel beside the terminal. Shows the 5–8 most relevant commands for the current tab + current state. Updates when either changes.

Example for `postgres` tab at `state2_thundering_herd`:
```sql
SELECT count(*), wait_event FROM pg_stat_activity
  WHERE state='active' GROUP BY wait_event;
```

**Design rule:** The terminal is the primary diagnostic tool. The Socratic loop points users toward it. The cheatsheet prevents them from getting stuck on syntax.

---

## Code Panel (Monaco)

Full-file Monaco editor. Shows the actual source file running inside the container.

**Behavior:**
- File tab bar at top (e.g. `app/cache.py`, `postgres/postgresql.conf`)
- Scrollable — the whole file, not a snippet
- `# TODO:` comments injected at fix locations as signposts
- "Apply" button triggers `POST /session/{id}/config` with full file content
- After Apply: TODO comment removed, green checkmark in gutter, service hot-reloads

**Example — `app/cache.py` at state2_thundering_herd:**
```python
import redis
import random

r = redis.Redis(host='redis', port=6379)

CACHE_TTL = 300  # TODO: All keys expire at the same time — what could you change here?

def get_url(short_code: str) -> str:
    cached = r.get(short_code)
    if cached:
        return cached.decode()
    url = db.query(f"SELECT url FROM urls WHERE short_code = '{short_code}'")
    r.set(short_code, url, ex=CACHE_TTL)
    return url
```

**Design rule:** Show the whole file. The `# TODO:` names the concept, not the fix. Never pre-fill the answer. The user must make the change themselves.

---

## Chat / Socratic Loop

Input box + conversation thread at the bottom.

**Behavior:**
- User types a hypothesis or question
- Sends to `POST /session/{id}/diagnose` with current state + live metrics snapshot + conversation history
- Claude Opus responds with exactly one question, max 3 sentences
- Never explains — only asks
- References specific metric values from context ("Your p99 is at 847ms — what do you think is queuing up?")

**Visual treatment:**
- User messages: right-aligned, dark background
- Socratic responses: left-aligned, lighter background, slightly distinct typography
- No "thinking" spinner — the response streams in token by token

---

## Scorecard

Shown at tier completion and at session end.

**Per-tier:**
- Concepts demonstrated (e.g. "cache-aside ✅", "TTL jitter ✅")
- Time to fix
- Number of Socratic rounds before correct hypothesis

**Session summary:**
- All concepts touched across all tiers
- Any ❌ concepts → links to the hellointerview KB article for that concept
- "Your weak spots" section — concepts where you needed more hints

---

## Tier Badge

Small badge in the header, earned on tier completion. Visual reward, not gamification bloat.

- Tier 1: "Cache Layer" badge
- Tier 2: "Thundering Herd" badge
- Tier 3: "Hot Key" badge

---

## Color Palette and Tone

The simulator should feel like a real infrastructure monitoring tool, not a coding bootcamp. Dark theme. Monospace fonts for metrics and terminal. Minimal color — only red/orange/green for health states. No confetti, no mascots.

The UX goal is: this should feel like a real ops console that happens to also be teaching you something.

### Design Tokens (from the live demo)

```css
--bg:    #0c0c10   /* page background */
--s1:    #111117   /* surface 1 */
--s2:    #17171f   /* surface 2 */
--s3:    #1e1e28   /* surface 3 (panels) */
--s4:    #252530   /* surface 4 */
--b1:    #252530   /* border 1 */
--b2:    #30303e   /* border 2 */
--b3:    #3d3d52   /* border 3 */
--t1:    #e4e4f0   /* primary text */
--t2:    #8080a8   /* secondary text */
--t3:    #4a4a66   /* muted text */
--green: #34d399   /* healthy / ok */
--red:   #f87171   /* degraded / error */
--amber: #fbbf24   /* warning */
--teal:  #38bdf8   /* Redis / info */
--acc:   #818cf8   /* accent / interactive */

/* Fonts */
--mono:  'IBM Plex Mono', monospace   /* metrics, terminal, code */
--sans:  'Inter', -apple-system       /* UI text */
```

The interactive demo is at [docs/demo.html](demo.html) — open in a browser to see the target UI with stubbed data.
