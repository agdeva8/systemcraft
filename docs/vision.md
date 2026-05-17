# Vision

## The One-Line Version

SystemCraft teaches distributed systems concepts by putting engineers inside real running infrastructure that breaks — one concept per failure, learned at the exact moment it is relevant.

---

## The Problem

There is a wall between reading about distributed systems and understanding them.

Every senior engineer remembers the first time they watched Postgres saturate at 3am. They don't remember the article they read about connection pooling — they remember the incident, the specific query, what they did to fix it. That memory never leaves.

Most engineers preparing for senior-level roles have never had that. They've read the articles. They can recite the patterns. But when an interviewer asks "what would you do if your cache layer failed?" they answer from memory, not intuition.

**The gap is not knowledge. It's the absence of felt experience.**

Existing platforms address this with more content — more articles, videos, mock interviews. SystemCraft addresses it differently: by manufacturing the experience itself.

---

## What It Actually Teaches

SystemCraft does not teach system design. It teaches **transferable concepts** that appear inside well-known systems.

The URL shortener scenario is not about URL shorteners. It is about:

| What breaks in the simulation | Concept being taught |
|---|---|
| Postgres saturates under read load | Connection pool exhaustion |
| Same URLs hit the database repeatedly | Cache-aside pattern |
| Cache TTLs expire simultaneously | Thundering herd problem |
| One URL goes viral, Redis CPU spikes | Hot key problem, L1 local caching |

A user who completes this scenario walks away knowing: when you see a read-heavy workload with repeated lookups, reach for a cache. When you add a cache, think about TTL jitter. When one key gets disproportionate traffic, you need L1 local caching. These patterns apply to Twitter timelines, product pages, API responses — anything they will ever build.

**The URL shortener is the vehicle. Connection pool exhaustion is the cargo.**

---

## The Core Interaction Model

**The system starts broken. The user fixes it.**

This is the inversion that makes SystemCraft different from every competing tool. Other platforms ask users to design a system, then tell them if it was correct. SystemCraft gives users a running system, breaks it in front of them, and asks them to diagnose and repair it.

```
BOOT  →  OBSERVE (metrics turn red)  →  TERMINAL DIAGNOSE  →  CHAT HYPOTHESIS
  ↑                                                                      ↓
REPEAT  ←  BREAK AGAIN  ←  TERMINAL VERIFY  ←  CODE FIX (Apply)
```

Each break teaches one concept. Each fix reveals the next failure. By the end of a 30-minute scenario, the user has experienced six concepts under pressure — not read about them passively.

### The Three Layers of Every Scenario

**Layer 1 — Context card (2 minutes)**  
Not a lesson. Just enough to make the failure meaningful: what the system does, what the core operation is, why it will break.

**Layer 2 — The simulation**  
Pre-wired running Docker infrastructure. Traffic dial. Live metrics. Architecture diagram that builds itself as the user makes decisions. Real Postgres, real Redis, real k6 load — resource-constrained so 5,000 synthetic requests produce the same failure modes as 1 million real ones.

**Layer 3 — The Socratic loop**  
Powered by Claude Opus. When something breaks, the loop does not explain — it asks. If the user doesn't know, it shows the internals (connection pool filling, keyspace, partition lag). The concept is taught at the exact moment it is relevant. That is when it sticks.

---

## Why Users Remember This

Research on learning retention: passive reading produces 10–20% retention after one week. Active recall under pressure produces 60–80%. Emotionally significant events — the system you built failing in front of you — produce near-permanent encoding.

SystemCraft manufactures the emotional significance. You watched your own Postgres die. You caused the thundering herd. You fixed it with TTL jitter. You will never forget what TTL jitter is.

---

## The Two Entry Points

**Scenario-first** — start with a healthy system, break it yourself  
`/scenario/url_shortener` → baseline → cache → thundering herd → hot key

**Concept-first** — jump directly to any concept mid-failure  
`/concept/thundering-herd` → boots into `url_shortener/state2_thundering_herd`, KB article opens in sidebar, Socratic loop starts with `concept_target=ttl-jitter`

Concept-first is the key differentiator for interview prep. An engineer who knows they're weak on thundering herd doesn't want to sit through three prior tiers — they jump directly to the broken state and fix it.

---

## Scenario Catalog

All 8 scenarios. Each teaches a specific cluster of concepts.

| Scenario | Vehicle | Core Concepts |
|---|---|---|
| `url_shortener` | URL Shortener | Cache-aside, TTL jitter, thundering herd, hot key, L1 cache |
| `write_scaling` | Pastebin | Async queues, write decoupling, backpressure, DLQ, LSM trees |
| `fan_out` | Twitter/Notifications | Fan-out on write vs read, write amplification, eventual consistency |
| `rate_limiting` | API Gateway | Token bucket, sliding window, Redis atomic ops, distributed RL |
| `blob_store` | S3-like Storage | Presigned URLs, multipart upload, CDN caching, origin protection |
| `stream_proc` | Analytics Pipeline | Kafka partitions, consumer groups, at-least-once, offset management |
| `search` | Job Board | Inverted index, relevance scoring, index refresh lag, shard routing |
| `consistency` | Bank Transfer | Two-phase commit, saga pattern, idempotency keys, distributed txns |

---

## Competitive Landscape

| Capability | hellointerview | systemdesignsimulator.org | Codemia | **SystemCraft** |
|---|---|---|---|---|
| Real running infrastructure | ✗ | ✗ | ✗ | ✅ |
| Failure you caused yourself | ✗ | ✗ | ✗ | ✅ |
| Hands-on terminal (psql, redis-cli) | ✗ | ✗ | ✗ | ✅ |
| Socratic diagnosis loop | ✗ | ✗ | Partial | ✅ |
| Live internals windows | ✗ | Animated | ✗ | ✅ Real data |
| Concept-first catalog | ✗ | ✗ | ✗ | ✅ |
| Diagram builds from user decisions | ✗ | ✗ | ✗ | ✅ |

### The natural partnership

hellointerview has the best map. SystemCraft is the training ground. The flywheel: every ❌ on the SystemCraft scorecard links to the specific hellointerview article covering that concept. Users fail in the sim, read the article, come back and win. That partnership is the moat.

---

## Unit Economics

Cost per session: ~$0.08–0.15 at spot pricing (Docker containers + Opus API calls).  
At 10,000 sessions/month: $800–1,500 in infrastructure.  
Viable at any reasonable subscription price point ($20–40/mo).

---

## The Pitch

Engineers do not remember the articles they read. They remember the systems they broke. SystemCraft manufactures that experience — one concept at a time, inside real infrastructure, guided by a Socratic loop that teaches at the exact moment of failure. It is the only platform that provides both the training ground and the diagnosis, not just the map.
