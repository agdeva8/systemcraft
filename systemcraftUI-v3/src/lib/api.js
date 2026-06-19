const API_BASE = import.meta.env.VITE_API_URL || ''

export async function fetchCatalog() {
  const res = await fetch(`${API_BASE}/api/catalog`)
  if (!res.ok) throw new Error(`catalog fetch failed: ${res.status}`)
  return res.json()
}

export function bootEventSource(session_id) {
  return new EventSource(`${API_BASE}/api/session/${session_id}/boot`)
}

export function waitForBoot(session_id, { onProgress, timeoutMs = 180000 } = {}) {
  return new Promise((resolve, reject) => {
    const es = bootEventSource(session_id)
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      es.close()
      reject(new Error('Session boot timed out'))
    }, timeoutMs)

    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data)
        onProgress?.(data)
        if (data.done) {
          if (settled) return
          settled = true
          clearTimeout(timer)
          es.close()
          if (data.error) reject(new Error(data.error))
          else resolve(data)
        }
      } catch (err) {
        console.warn('boot event parse failed', err, e.data)
      }
    }

    es.onerror = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      es.close()
      reject(new Error('Boot stream disconnected'))
    }
  })
}

export async function getSessionInfo(session_id) {
  const res = await fetch(`${API_BASE}/api/session/${session_id}`)
  if (!res.ok) return null
  return res.json()
}

export async function createSession({ scenario, boot_state = null, concept_target = null, user_tag = null }) {
  const res = await fetch(`${API_BASE}/api/session/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scenario, boot_state, concept_target, user_tag }),
  })
  if (!res.ok) throw new Error(`session create failed: ${res.status}`)
  return res.json()
}

export async function destroySession(sessionId, useBeacon = false) {
  const url = `${API_BASE}/api/session/${sessionId}`
  if (useBeacon) {
    try {
      fetch(url, { method: 'DELETE', keepalive: true })
    } catch {}
    return
  }
  await fetch(url, { method: 'DELETE' })
}

export async function applyState(session_id, state) {
  const res = await fetch(`${API_BASE}/api/session/${session_id}/state`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state }),
  })
  if (!res.ok) {
    try {
      const body = await res.json()
      throw new Error(body.error || `applyState failed: ${res.status}`)
    } catch (e) {
      if (e.message?.startsWith('applyState')) throw e
      throw new Error(`applyState failed: ${res.status}`)
    }
  }
  return res.json()
}

export async function setTraffic(session_id, virtual_users) {
  const res = await fetch(`${API_BASE}/api/session/${session_id}/traffic`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ virtual_users }),
  })
  if (!res.ok) {
    try {
      const body = await res.json()
      throw new Error(body.error || `setTraffic failed: ${res.status}`)
    } catch (e) {
      if (e.message?.startsWith('setTraffic')) throw e
      throw new Error(`setTraffic failed: ${res.status}`)
    }
  }
  return res.json()
}

export async function sendDiagnose(session_id, message, context) {
  const res = await fetch(`${API_BASE}/api/session/${session_id}/diagnose`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, context }),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`diagnose failed: ${res.status} ${body}`.trim())
  }
  return res.json()
}

export function streamAssist(session_id, message, history, code_context, terminal_context, { onToken, onDone, onError }) {
  const controller = new AbortController()
  ;(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/session/${session_id}/assist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, history, code_context, terminal_context }),
        signal: controller.signal,
      })
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        const lines = buf.split('\n')
        buf = lines.pop()
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue
          try {
            const data = JSON.parse(line.slice(6))
            if (data.error) { onError?.(data.error); return }
            if (data.done) { onDone?.(); return }
            if (data.token) onToken?.(data.token)
          } catch (err) {
            console.warn('assist event parse failed', err, line)
          }
        }
      }
      onDone?.()
    } catch (err) {
      if (err.name !== 'AbortError') onError?.(err.message)
    }
  })()
  return () => controller.abort()
}

export async function fetchCheatsheet(session_id, service) {
  const res = await fetch(`${API_BASE}/api/session/${session_id}/cheatsheet/${service}`)
  return res.json()
}

export async function fetchCodefile(session_id, filename) {
  const res = await fetch(`${API_BASE}/api/session/${session_id}/codefile/${encodeURIComponent(filename)}`)
  return res.json()
}

export async function applyConfig(session_id, filename, content) {
  const res = await fetch(`${API_BASE}/api/session/${session_id}/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, content }),
  })
  return res.json()
}

export async function fetchInternals(session_id, datastore) {
  const res = await fetch(`${API_BASE}/api/session/${session_id}/internals/${datastore}`)
  return res.json()
}

export async function addComponent(session_id, component) {
  const res = await fetch(`${API_BASE}/api/session/${session_id}/component`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ component }),
  })
  if (!res.ok) {
    throw new Error(`addComponent failed with status ${res.status}`)
  }
  return res.json()
}

export async function removeComponent(session_id, component) {
  const res = await fetch(`${API_BASE}/api/session/${session_id}/component/${encodeURIComponent(component)}`, {
    method: 'DELETE',
  })
  return res.json()
}

export function metricsEventSource(session_id) {
  return new EventSource(`${API_BASE}/api/session/${session_id}/metrics`)
}

export function logsEventSource(session_id, grep = '', caseSensitive = false, regexMode = false) {
  const params = new URLSearchParams()
  if (grep) params.append('grep', grep)
  if (caseSensitive) params.append('caseSensitive', 'true')
  if (regexMode) params.append('regexMode', 'true')
  const queryString = params.toString()
  return new EventSource(`${API_BASE}/api/session/${session_id}/logs${queryString ? '?' + queryString : ''}`)
}

export async function findSessionByConcept(userTag, concept) {
  const params = new URLSearchParams({ user_tag: userTag, concept })
  const res = await fetch(`${API_BASE}/api/session/find?${params}`)
  if (!res.ok) return null
  return res.json()
}

export async function saveSession(sessionId, userTag, label = '') {
  const res = await fetch(`${API_BASE}/api/session/${sessionId}/save`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-User-Tag': userTag },
    body: JSON.stringify({ label }),
  })
  if (!res.ok) throw new Error(`save failed: ${res.status}`)
  return res.json()
}

export async function listSavedSessions(userTag) {
  const res = await fetch(`${API_BASE}/api/sessions/saved`, {
    headers: { 'X-User-Tag': userTag },
  })
  if (!res.ok) throw new Error(`list failed: ${res.status}`)
  return res.json()
}

export async function resumeSession(savedId, userTag = '') {
  const res = await fetch(`${API_BASE}/api/sessions/saved/${savedId}/resume`, {
    method: 'POST',
    headers: { 'X-User-Tag': userTag },
  })
  if (!res.ok) {
    if (res.status === 409) {
      const body = await res.json()
      const err = new Error('concurrent_session')
      err.status = 409
      err.existing_session_id = body.existing_session_id
      throw err
    }
    throw new Error(`resume failed: ${res.status}`)
  }
  return res.json()
}

export async function deleteSavedSession(savedId) {
  const res = await fetch(`${API_BASE}/api/sessions/saved/${savedId}`, {
    method: 'DELETE',
  })
  if (!res.ok) throw new Error(`delete failed: ${res.status}`)
  return res.json()
}

export async function renameSavedSession(savedId, label) {
  const res = await fetch(`${API_BASE}/api/sessions/saved/${savedId}/rename`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label }),
  })
  if (!res.ok) throw new Error(`rename failed: ${res.status}`)
  return res.json()
}

export async function fetchScaleConfig() {
  const res = await fetch(`${API_BASE}/api/config/scale`)
  if (!res.ok) return { vu_scale_factor: 10, max_actual_vus: 200, rps_per_vu: 15, display_scale: 10 }
  return res.json()
}

export async function fetchEvents(session_id) {
  try {
    const res = await fetch(`${API_BASE}/api/session/${session_id}/events`)
    if (!res.ok) return { produced: [], consumed: [] }
    return res.json()
  } catch {
    return { produced: [], consumed: [] }
  }
}

export async function fetchAggregates(session_id) {
  try {
    const res = await fetch(`${API_BASE}/api/session/${session_id}/aggregates`)
    if (!res.ok) return { aggregates: [], total_events: 0, distinct_types: 0 }
    return res.json()
  } catch {
    return { aggregates: [], total_events: 0, distinct_types: 0 }
  }
}

export async function fetchManifest(session_id) {
  const res = await fetch(`${API_BASE}/api/session/${session_id}/manifest`)
  if (!res.ok) throw new Error(`manifest fetch failed: ${res.status}`)
  return res.json()
}

export async function scaleConsumers(session_id, count) {
  try {
    const res = await fetch(`${API_BASE}/api/session/${session_id}/kafka/consumers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ count }),
    })
    if (!res.ok) throw new Error(`scaleConsumers failed: ${res.status}`)
    return res.json()
  } catch (err) {
    if (err.message?.startsWith('scaleConsumers failed:')) throw err
    throw new Error(`scaleConsumers failed`)
  }
}

export async function killConsumer(session_id) {
  try {
    const res = await fetch(`${API_BASE}/api/session/${session_id}/kafka/consumers/kill`, {
      method: 'POST',
    })
    if (!res.ok) throw new Error(`killConsumer failed: ${res.status}`)
    return res.json()
  } catch (err) {
    if (err.message?.startsWith('killConsumer failed:')) throw err
    throw new Error(`killConsumer failed`)
  }
}

export async function setPartitions(session_id, count) {
  try {
    const res = await fetch(`${API_BASE}/api/session/${session_id}/kafka/partitions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ count }),
    })
    if (!res.ok) throw new Error(`setPartitions failed: ${res.status}`)
    return res.json()
  } catch (err) {
    if (err.message?.startsWith('setPartitions failed:')) throw err
    throw new Error(`setPartitions failed`)
  }
}

export async function setPubsub(session_id, enabled) {
  try {
    const res = await fetch(`${API_BASE}/api/session/${session_id}/kafka/pubsub`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    })
    if (!res.ok) throw new Error(`setPubsub failed: ${res.status}`)
    return res.json()
  } catch (err) {
    if (err.message?.startsWith('setPubsub failed:')) throw err
    throw new Error(`setPubsub failed`)
  }
}

export async function fetchKafkaState(session_id) {
  try {
    const res = await fetch(`${API_BASE}/api/session/${session_id}/kafka/state`)
    if (!res.ok) return { partitions: [], analytics: { members: 0, lag: 0 }, pubsub: { enabled: false, members: 0, lag: 0, consumed: 0 } }
    return res.json()
  } catch {
    return { partitions: [], analytics: { members: 0, lag: 0 }, pubsub: { enabled: false, members: 0, lag: 0, consumed: 0 } }
  }
}

export async function fetchScorecard(sessionId) {
  try {
    const [info, catalog] = await Promise.all([
      getSessionInfo(sessionId),
      fetchCatalog(),
    ])
    if (!info) return { error: 'session info unavailable' }
    return computeScorecardData(info, catalog)
  } catch (err) {
    return { error: err.message || 'scorecard fetch failed' }
  }
}

function computeScorecardData(info, catalog) {
  const scenario = info.scenario || 'url_shortener'
  const state = info.state || 'state0_baseline'
  const createdAt = info.created_at ? info.created_at * 1000 : null // convert to ms epoch
  const diagnoseCalls = info.diagnose_calls || 0
  const bootTimeMs = info.boot_time_ms || 0
  const runningComponents = info.running_components || []

  // ── Find scenario metadata ──────────────────────────────────────────
  const scenarioObj = (catalog.scenarios || []).find(s => s.id === scenario) || {}
  const totalStates = scenarioObj.states || 4

  // ── Parse current tier index from state name ────────────────────────
  // state0_baseline → 0, state1_cache → 1, etc.
  const stateNumMatch = state.match(/state(\d+)/)
  const currentTierIndex = stateNumMatch ? parseInt(stateNumMatch[1], 10) : 0
  const tiersCleared = currentTierIndex + 1

  // ── Collect concepts for this scenario from catalog shelves ─────────
  const scenarioConcepts = []
  for (const shelf of catalog.shelves || []) {
    for (const c of shelf.concepts || []) {
      if (c.scenario === scenario && !scenarioConcepts.find(sc => sc.slug === c.slug)) {
        scenarioConcepts.push(c)
      }
    }
  }
  scenarioConcepts.sort((a, b) => {
    const ti = parseInt((a.tier || 'T1').replace('T', ''))
    const tj = parseInt((b.tier || 'T1').replace('T', ''))
    return ti - tj
  })

  // ── Build tier ladder from state ordinal ────────────────────────────
  // Generate tiers T1..T{N} where N = totalStates, marking each done
  // based on currentTierIndex derived from state name.
  const tiers = []
  for (let i = 0; i < totalStates; i++) {
    const concept = scenarioConcepts[i] || {}
    const done = i <= currentTierIndex
    tiers.push({
      t: `T${i + 1}`,
      name: concept.title || `Tier ${i + 1}`,
      done,
      sub: done
        ? `Cleared — ${concept.title || `state ${i}`}`
        : (i === currentTierIndex + 1 ? 'In progress' : 'Locked'),
      concept: concept.slug || '',
    })
  }

  // ── Concepts touched ──────────────────────────────────────────────────
  const conceptsTouched = scenarioConcepts.map((c, i) => {
    // Mark concept as "touched" if its tier index <= current tier index
    const conceptTier = parseInt((c.tier || 'T1').replace('T', '')) - 1
    const touched = conceptTier <= currentTierIndex
    return {
      name: c.title,
      slug: c.slug,
      ok: touched,
      tier: c.tier,
    }
  })
  // If concepts list is shorter than tiers, pad with tier entries
  if (conceptsTouched.length === 0) {
    for (let i = 0; i < totalStates; i++) {
      const done = i <= currentTierIndex
      conceptsTouched.push({
        name: `T${i + 1} — ${i < totalStates ? 'Diagnose & fix' : 'Master'}`,
        slug: '',
        ok: done,
        tier: `T${i + 1}`,
      })
    }
  }

  // ── Score computation ──────────────────────────────────────────────────
  // Base: tiers cleared as proportion of total
  const tierScore = Math.round((tiersCleared / Math.max(totalStates, tiersCleared)) * 60)
  // Component bonus: each extra component beyond baseline = up to 25
  const componentId = { redis: 'redis', kafka: 'kafka', cassandra: 'cassandra', s3: 's3', elasticsearch: 'elasticsearch' }
  const addableCount = scenarioConcepts.filter(c =>
    runningComponents.some(rc => rc === (componentId[c.stack?.[0]] || c.stack?.[0]))
  ).length
  const componentScore = Math.min(addableCount * 15, 25)
  // Time efficiency bonus: under 10min = full 15, scaled down to 0
  let timeScore = 0
  if (createdAt) {
    const sessionMinutes = (Date.now() - createdAt) / 60000
    timeScore = Math.max(0, Math.round(15 * (1 - sessionMinutes / 45)))
  }
  const score = Math.min(tierScore + componentScore + timeScore, 100)

  // ── Session duration ──────────────────────────────────────────────────
  let durationFormatted = '—'
  if (createdAt) {
    const elapsed = Date.now() - createdAt
    const mins = Math.floor(elapsed / 60000)
    const secs = Math.floor((elapsed % 60000) / 1000)
    durationFormatted = `${mins}:${String(secs).padStart(2, '0')}`
  }

  // ── Before/after deltas ──────────────────────────────────────────────
  const deltas = computeDeltas(scenario, tiersCleared, totalStates)

  // ── Adjacent concepts (from other scenarios) ─────────────────────────
  const nextConcepts = []
  for (const shelf of catalog.shelves || []) {
    for (const c of shelf.concepts || []) {
      if (c.scenario === scenario) continue
      if (nextConcepts.length >= 3) break
      nextConcepts.push({
        title: c.title,
        desc: c.desc || '',
        slug: c.slug,
        scenario: c.scenario,
        tier: c.tier,
      })
    }
    if (nextConcepts.length >= 3) break
  }

  // ── Fixes count ──────────────────────────────────────────────────────
  const fixesApplied = tiersCleared > 0 ? tiersCleared : 1

  // ── Cost estimate ────────────────────────────────────────────────────
  const opusCost = diagnoseCalls > 0 ? `$${(diagnoseCalls * 0.03).toFixed(2)}` : '$0.00'

  const headlineConcept = conceptsTouched[currentTierIndex]?.name || ''

  return {
    scenario,
    state,
    tiersCleared,
    totalStates,
    tiers,
    conceptsTouched,
    score,
    durationFormatted,
    durationMs: createdAt ? Date.now() - createdAt : 0,
    deltas,
    nextConcepts,
    tutorTurns: diagnoseCalls,
    fixesApplied,
    opusCost,
    runningComponents,
    bootTimeMs,
    createdAt,
    headline: tiersCleared > 0
      ? `You diagnosed ${headlineConcept.toLowerCase() || 'the root cause'}.`
      : 'You started the diagnostic journey.',
    headlineSub: totalStates > 1
      ? `${tiersCleared} of ${totalStates} tiers cleared${durationFormatted !== '—' ? ` in ${durationFormatted}` : ''}.`
      : 'Session completed.',
  }
}

function computeDeltas(scenario, tiersCleared, totalStates) {
  const scenarios = {
    url_shortener: [
      { k: 'p99 latency', before: '847ms', after: '11ms', ok: true },
      { k: 'error rate', before: '2.4%', after: '0.0%', ok: true },
      { k: 'db cpu', before: '98%', after: '14%', ok: true },
      { k: 'redis hit ratio', before: '—', after: '92.3%', ok: true },
    ],
    stream_proc: [
      { k: 'ingest p99', before: '3.2s', after: '42ms', ok: true },
      { k: 'db pool used', before: '96/100', after: '4/100', ok: true },
      { k: 'consumer lag', before: '—', after: 'draining', ok: true },
      { k: 'throughput', before: '18/s', after: '1,240/s', ok: true },
    ],
  }

  const base = scenarios[scenario] || scenarios.url_shortener
  // Return the deltas relevant to how many tiers were cleared
  if (tiersCleared >= totalStates) return base
  // Partial progress: show relevant subset
  const count = Math.max(2, Math.min(tiersCleared + 1, base.length))
  return base.slice(0, count)
}

export async function registerUser(userTag, username) {
  try {
    const res = await fetch((import.meta.env.VITE_API_URL || '') + '/api/user/me', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_tag: userTag, username }),
    })
    if (!res.ok) return null
    return res.json()
  } catch { return null }
}

export function createHeartbeatWs(sessionId, { onOpen, onClose } = {}) {
  const wsBase = API_BASE
    ? API_BASE.replace(/^http/, 'ws')
    : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`
  const url = `${wsBase}/api/session/${sessionId}/heartbeat`
  let ws = null
  let pingInterval = null
  let retries = 0
  let destroyed = false

  function connect() {
    if (destroyed) return
    ws = new WebSocket(url)

    ws.onopen = () => {
      retries = 0
      onOpen?.()
      pingInterval = setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send('ping')
        }
      }, 10000)
    }

    ws.onclose = () => {
      clearInterval(pingInterval)
      onClose?.()
      if (!destroyed && retries < 5) {
        retries++
        setTimeout(connect, 2000)
      }
    }

    ws.onerror = () => {}
  }

  connect()

  return {
    getWs: () => ws,
    cleanup: () => {
      destroyed = true
      clearInterval(pingInterval)
      if (!ws) return
      if (ws.readyState === WebSocket.OPEN) {
        ws.close()
      } else if (ws.readyState === WebSocket.CONNECTING) {
        ws.onopen = () => ws.close()
      }
    },
  }
}
