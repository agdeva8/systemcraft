/* SystemCraft UI kit — Session workspace.
   Dockview-style layout: tabbed left dock (Tutor / Console / Editor) + Architecture,
   with a resizable splitter and maximize toggles. Dual-mode. */
const { useState: useS, useEffect: useE, useRef: useR } = React;

/* ── tiny python highlighter ────────────────────────────────────────────── */
function hl(line) {
  const re = /(#.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|\b(\d+)\b|\b(import|from|def|return|if|else|elif|for|in|class|async|await|with|as|True|False|None|raise|try|except|lambda|and|or|not|is)\b/g;
  const out = []; let last = 0, m, i = 0;
  while ((m = re.exec(line))) {
    if (m.index > last) out.push(<span key={i++}>{line.slice(last, m.index)}</span>);
    let c = 'var(--ink-2)';
    if (m[1]) c = 'var(--ink-4)'; else if (m[2]) c = 'var(--ok)'; else if (m[3]) c = 'var(--warn)'; else if (m[4]) c = 'var(--accent)';
    out.push(<span key={i++} style={{ color: c }}>{m[0]}</span>);
    last = m.index + m[0].length;
  }
  if (last < line.length) out.push(<span key={i++}>{line.slice(last)}</span>);
  return out.length ? out : '\u00a0';
}

const FILES = {
  'cache.py': { dir:'app', lang:'python', code:
`import redis
import os
import random
import logging

logger = logging.getLogger(__name__)

redis_client = redis.Redis(
    host=os.getenv("REDIS_HOST", "redis"),
    port=6379,
    db=0,
    decode_responses=True,
    socket_connect_timeout=2,
    socket_timeout=2,
)

# TODO: wrap reads in cache-aside
def get_user(user_id):
    return db.query(user_id)` },
  'main.py': { dir:'app', lang:'python', code:
`from fastapi import FastAPI
from app.cache import get_user

app = FastAPI()

@app.get("/users/{user_id}")
def read_user(user_id: int):
    # every request hits postgres directly
    return get_user(user_id)` },
  'postgresql.conf': { dir:'postgres', lang:'conf', code:
`max_connections = 100
shared_buffers = 128MB
# pool exhausts under burst load
work_mem = 4MB
effective_cache_size = 512MB` },
};

const BOOT = ['creating container…','bringing up postgres','starting app server','metrics streaming'];

/* ── panel tab descriptor ───────────────────────────────────────────────── */
const TABS = [
  { id:'tutor',   n:'3', name:'Socratic Tutor', verb:'Understand', icon:'sparkles', ring:'var(--accent)' },
  { id:'console', n:'1', name:'Live Console',    verb:'Observe',    icon:'terminal', ring:'var(--crit)' },
  { id:'editor',  n:'4', name:'Code Editor',     verb:'Fix',        icon:'code',     ring:'var(--ok)' },
];

function TabBtn({ t, active, onClick }) {
  return (
    <button onClick={onClick} style={{ display:'flex', alignItems:'center', gap:9, padding:'9px 16px', border:'none', cursor:'pointer',
      background: active ? 'var(--surface)' : 'transparent', borderRight:'1px solid var(--border)',
      borderBottom: active ? '2px solid var(--accent)' : '2px solid transparent', position:'relative', flexShrink:0 }}>
      <span style={{ width:20, height:20, borderRadius:'50%', border:`1.5px solid ${active?t.ring:'var(--border-strong)'}`, color: active?t.ring:'var(--ink-4)',
        display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}><Icon name={t.icon} size={11} stroke={2} /></span>
      <span style={{ textAlign:'left', lineHeight:1.15 }}>
        <span style={{ display:'block', fontFamily:'var(--font-mono)', fontSize:'0.8125rem', fontWeight:600, whiteSpace:'nowrap', color: active?'var(--ink)':'var(--ink-3)' }}>{t.name}</span>
        <span style={{ display:'block', fontFamily:'var(--font-mono)', fontSize:'0.5625rem', whiteSpace:'nowrap', color: active?t.ring:'var(--ink-4)' }}>{t.verb}</span>
      </span>
    </button>
  );
}

function DockBtns({ onMax }) {
  return (
    <div style={{ display:'flex', alignItems:'center', gap:2, padding:'0 8px' }}>
      <button onClick={onMax} title="maximize" style={iconBtn}><Icon name="arrowUpRight" size={15}/></button>
    </div>
  );
}
const iconBtn = { display:'flex', alignItems:'center', justifyContent:'center', width:28, height:28, borderRadius:7,
  background:'transparent', border:'none', color:'var(--ink-4)', cursor:'pointer' };

/* ── Code editor body ───────────────────────────────────────────────────── */
function Editor({ phase, redisAdded, onReload }) {
  const [file, setFile] = useS('cache.py');
  const names = Object.keys(FILES);
  const idx = names.indexOf(file);
  const f = FILES[file];
  const lines = f.code.split('\n');
  const tree = [
    { dir:'app', files:['cache.py','main.py'] },
    { dir:'postgres', files:['postgresql.conf'] },
  ];
  return (
    <div style={{ display:'flex', height:'100%', minHeight:0 }}>
      {/* explorer */}
      <div style={{ width:188, flexShrink:0, borderRight:'1px solid var(--border)', background:'var(--surface-2)', overflow:'auto', padding:'10px 0' }}>
        <div className="sc-label" style={{ padding:'0 14px 8px' }}>Explorer</div>
        {tree.map(grp => (
          <div key={grp.dir}>
            <div style={{ display:'flex', alignItems:'center', gap:6, padding:'5px 12px', color:'var(--ink-3)', fontFamily:'var(--font-mono)', fontSize:'0.75rem' }}>
              <span style={{ color:'var(--ink-4)' }}>▾</span><Icon name="layers" size={13} style={{ color:'var(--ink-4)' }}/>{grp.dir}
            </div>
            {grp.files.map(nm => (
              <button key={nm} onClick={()=>setFile(nm)} style={{ display:'flex', alignItems:'center', justifyContent:'space-between', width:'100%',
                padding:'6px 12px 6px 30px', border:'none', cursor:'pointer', background: file===nm?'var(--accent-soft)':'transparent',
                borderLeft: file===nm?'2px solid var(--accent)':'2px solid transparent' }}>
                <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.75rem', color: file===nm?'var(--ink)':'var(--ink-3)' }}>{nm}</span>
                <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.5rem', color:'var(--warn)', background:'var(--warn-soft)', border:'1px solid var(--warn-line)', borderRadius:4, padding:'1px 4px' }}>TODO</span>
              </button>
            ))}
          </div>
        ))}
      </div>
      {/* editor */}
      <div style={{ flex:1, minWidth:0, display:'flex', flexDirection:'column' }}>
        {/* toolbar */}
        <div style={{ display:'flex', alignItems:'center', gap:8, padding:'7px 10px', borderBottom:'1px solid var(--border)', flexShrink:0 }}>
          <button style={iconBtn}><Icon name="layers" size={15}/></button>
          <button style={iconBtn}><Icon name="search" size={15}/></button>
          <div style={{ width:1, height:18, background:'var(--border)' }} />
          <button onClick={()=>setFile(names[(idx-1+names.length)%names.length])} style={miniBtn}>← Prev</button>
          <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.6875rem', color:'var(--ink-4)' }}>{idx+1}/{names.length}</span>
          <button onClick={()=>setFile(names[(idx+1)%names.length])} style={miniBtn}>Next →</button>
          <div style={{ flex:1 }} />
          <div style={{ display:'flex', alignItems:'center', gap:6, padding:'4px 10px', borderRadius:7, border:'1px solid var(--accent-line)', background:'var(--accent-soft)' }}>
            <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.75rem', color:'var(--ink)' }}>{file}</span>
            <span style={{ width:6, height:6, borderRadius:'50%', background:'var(--warn)' }} />
          </div>
        </div>
        {/* breadcrumb */}
        <div style={{ display:'flex', justifyContent:'space-between', padding:'7px 14px', borderBottom:'1px solid var(--border)', flexShrink:0 }}>
          <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.6875rem', color:'var(--ink-4)' }}>{f.dir} › {file}</span>
          <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.6875rem', color:'var(--ink-4)' }}>{f.lang}</span>
        </div>
        {/* code */}
        <div style={{ flex:1, minHeight:0, overflow:'auto', fontFamily:'var(--font-mono)', fontSize:'0.8125rem', lineHeight:1.85, padding:'8px 0' }}>
          {lines.map((ln,i) => (
            <div key={i} style={{ display:'flex', gap:16, padding:'0 16px', whiteSpace:'pre' }}>
              <span style={{ color:'var(--ink-4)', width:20, textAlign:'right', flexShrink:0, userSelect:'none' }}>{i+1}</span>
              <span>{hl(ln)}</span>
            </div>
          ))}
        </div>
        {/* footer */}
        <div style={{ display:'flex', justifyContent:'flex-end', padding:'10px 14px', borderTop:'1px solid var(--border)', flexShrink:0 }}>
          <Btn kind="secondary" size="sm" icon="play" onClick={onReload}>Reload app</Btn>
        </div>
      </div>
    </div>
  );
}
const miniBtn = { fontFamily:'var(--font-mono)', fontSize:'0.6875rem', color:'var(--ink-2)', background:'var(--surface-2)',
  border:'1px solid var(--border)', borderRadius:6, padding:'4px 9px', cursor:'pointer' };

/* ── Console body (multi-source log tabs) ───────────────────────────────── */
function ConsoleBody({ lines, phase, redisAdded }) {
  const key = phase==='degraded'?'degraded':phase==='fixed'?'fixed':'idle';
  const appLogs = {
    idle:[{ ts:'00:00', msg:'INFO  uvicorn running on http://0.0.0.0:8080', t:'dim' }],
    degraded:[
      { ts:'00:09', msg:'INFO  GET /users/8821 200 — 612ms', t:'dim' },
      { ts:'00:10', msg:'INFO  GET /users/1043 200 — 791ms', t:'warn' },
      { ts:'00:11', msg:'WARN  request queue depth 142 · workers saturated', t:'warn' },
      { ts:'00:12', msg:'ERROR GET /users/77 500 — pool timeout', t:'crit' },
    ],
    fixed:[
      { ts:'00:23', msg:'INFO  GET /users/8821 200 — 7ms (cache)', t:'ok' },
      { ts:'00:23', msg:'INFO  GET /users/1043 200 — 6ms (cache)', t:'ok' },
    ],
  };
  const pgLogs = {
    idle:[{ ts:'00:02', msg:'LOG  database system is ready to accept connections', t:'dim' }],
    degraded:[
      { ts:'00:11', msg:'LOG  too many clients already', t:'warn' },
      { ts:'00:12', msg:'FATAL remaining connection slots are reserved', t:'crit' },
      { ts:'00:12', msg:'LOG  active connections 94/100', t:'crit' },
    ],
    fixed:[{ ts:'00:23', msg:'LOG  active connections 18/100 — nominal', t:'ok' }],
  };
  const redisLogs = {
    idle:[{ ts:'--:--', msg:'redis booting…', t:'dim' }],
    degraded:[{ ts:'--:--', msg:'redis booting…', t:'dim' }],
    fixed:[
      { ts:'00:20', msg:'OK   accepting connections on :6379', t:'ok' },
      { ts:'00:23', msg:'cache hit ratio → 92.3%', t:'ok' },
    ],
  };
  const sources = [
    { id:'console',  label:'console',  data: lines },
    { id:'app',      label:'app logs', data: appLogs[key] },
    { id:'postgres', label:'postgres', data: pgLogs[key] },
    ...(redisAdded ? [{ id:'redis', label:'redis', data: redisLogs[key] }] : []),
  ];
  const [src, setSrc] = useS('console');
  const [q, setQ] = useS('');
  const active = sources.find(s => s.id===src) || sources[0];
  const data = active.data;
  const shown = q ? data.filter(l => (l.msg + ' ' + l.ts).toLowerCase().includes(q.toLowerCase())) : data;
  const end = useR(null);
  useE(() => { if (end.current) end.current.scrollTop = end.current.scrollHeight; }, [data, q]);
  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%', minHeight:0 }}>
      <div style={{ display:'flex', alignItems:'center', gap:8, padding:'6px 8px', borderBottom:'1px solid var(--border)', background:'var(--surface)', flexShrink:0 }}>
        <div style={{ display:'flex', gap:2, flex:1, overflowX:'auto' }}>
          {sources.map(s => (
            <button key={s.id} onClick={()=>setSrc(s.id)} style={{ fontFamily:'var(--font-mono)', fontSize:'0.6875rem', padding:'4px 11px', borderRadius:6, border:'none', cursor:'pointer', whiteSpace:'nowrap',
              background: src===s.id?'var(--surface-2)':'transparent', color: src===s.id?'var(--ink)':'var(--ink-4)' }}>{s.label}</button>
          ))}
        </div>
        <div style={{ display:'flex', alignItems:'center', gap:6, padding:'4px 9px', borderRadius:7, border:'1px solid var(--border)', background:'var(--surface-2)', flexShrink:0, width:148 }}>
          <Icon name="search" size={13} style={{ color:'var(--ink-4)', flexShrink:0 }} />
          <input value={q} onChange={e=>setQ(e.target.value)} placeholder="filter logs…"
            style={{ flex:1, minWidth:0, border:'none', background:'transparent', outline:'none', fontFamily:'var(--font-mono)', fontSize:'0.6875rem', color:'var(--ink)' }} />
          {q && <button onClick={()=>setQ('')} style={{ background:'transparent', border:'none', cursor:'pointer', color:'var(--ink-4)', padding:0, display:'flex' }}><Icon name="x" size={12}/></button>}
        </div>
      </div>
      <div ref={end} style={{ flex:1, minHeight:0, overflow:'auto', background:'var(--bg)', fontFamily:'var(--font-mono)', fontSize:'0.78rem', lineHeight:1.8, padding:'12px 16px' }}>
        {shown.length===0 && <div style={{ color:'var(--ink-4)' }}>{q?`no lines match “${q}”`:'no output yet…'}</div>}
        {shown.map((l,i) => (
          <div key={i} style={{ color: l.t==='ok'?'var(--ok)':l.t==='crit'?'var(--crit)':l.t==='warn'?'var(--warn)':'var(--ink-3)' }}>
            <span style={{ color:'var(--ink-4)', marginRight:10 }}>{l.ts}</span>{l.msg}
          </div>
        ))}
        {!q && <div style={{ color:'var(--accent)' }}>$ <span style={{ borderLeft:'7px solid var(--accent)', marginLeft:1, animation:'sc-blink 1.1s step-end infinite' }} /></div>}
      </div>
    </div>
  );
}

/* ── Tutor body ─────────────────────────────────────────────────────────── */
function TutorBody({ phase }) {
  const [msgs, setMsgs] = useS([
    { who:'tutor', text:'Boot the stack and run some load. Watch the metrics — what changes, and what stays still?' },
  ]);
  const [val, setVal] = useS('');
  const end = useR(null);
  useE(() => { if (end.current) end.current.scrollTop = end.current.scrollHeight; }, [msgs]);

  const socratic = [
    'Look at the connection count and CPU side by side. What does that gap tell you?',
    'If CPU is idle but connections are full — what resource runs out first?',
    'Where could you put something to absorb those reads before they hit the database?',
    'Right direction. What happens if every cached key expires at the same moment?',
  ];
  const [qi, setQi] = useS(0);

  useE(() => {
    if (phase === 'degraded') {
      setMsgs(m => [...m, { who:'tutor', text:'Postgres is at 94/100 connections but CPU is only 31%. What does that combination tell you about where the bottleneck lives?' }]);
    }
    if (phase === 'fixed') {
      setMsgs(m => [...m, { who:'tutor', text:'p99 dropped to 38ms and the pool drained. What changed — and why did the cache hit ratio settle at 92% instead of 100%?' }]);
    }
  }, [phase]);

  const send = (text) => {
    if (!text.trim()) return;
    setMsgs(m => [...m, { who:'you', text }]);
    setVal('');
    const nextQ = socratic[qi % socratic.length];
    setQi(i => i + 1);
    setTimeout(() => setMsgs(m => [...m, { who:'tutor', text: nextQ }]), 500);
  };

  const hints = phase === 'degraded'
    ? ['Pool exhaustion?', 'Reads need a cache', 'Check CPU vs connections']
    : phase === 'fixed'
    ? ['TTL jitter matters', 'Why not 100% hit rate?']
    : ['Waiting for metrics…'];

  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%' }}>
      <div ref={end} style={{ flex:1, overflow:'auto', padding:16, display:'flex', flexDirection:'column', gap:13 }}>
        {msgs.map((m, i) => (
          <div key={i} style={{ display:'flex', flexDirection:'column', gap:5, maxWidth:'90%',
            alignSelf: m.who==='you'?'flex-end':'flex-start', alignItems: m.who==='you'?'flex-end':'flex-start' }}>
            <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.5625rem', letterSpacing:'0.08em',
              textTransform:'uppercase', color: m.who==='you'?'var(--ink-4)':'var(--accent)' }}>{m.who}</span>
            <div style={{ padding:'10px 14px', borderRadius:'var(--radius-lg)', fontFamily:'var(--font-sans)',
              fontSize:'0.875rem', lineHeight:1.55,
              ...(m.who==='you'
                ? { background:'var(--accent)', color:'var(--accent-ink)', borderTopRightRadius:5, boxShadow:'var(--shadow-accent)' }
                : { background:'var(--surface-2)', color:'var(--ink-2)', border:'1px solid var(--border)', borderTopLeftRadius:5 })
            }}>{m.text}</div>
          </div>
        ))}
      </div>
      {/* hint chips */}
      <div style={{ display:'flex', gap:6, padding:'8px 14px 0', flexWrap:'wrap' }}>
        {hints.map((h,i) => (
          <button key={i} onClick={() => send(h)} style={{ fontFamily:'var(--font-mono)', fontSize:'0.6875rem',
            padding:'5px 11px', borderRadius:999, border:'1px dashed var(--border-2)', background:'transparent',
            color:'var(--ink-3)', cursor:'pointer', whiteSpace:'nowrap' }}>{h}</button>
        ))}
      </div>
      {/* input */}
      <div style={{ padding:14, borderTop:'1px solid var(--border)', display:'flex', gap:8 }}>
        <div style={{ flex:1, display:'flex', gap:8, background:'var(--surface)', border:'1px solid var(--border-2)',
          borderRadius:'var(--radius-md)', padding:'4px 4px 4px 12px' }}>
          <input value={val} onChange={e => setVal(e.target.value)} onKeyDown={e => e.key==='Enter' && send(val)}
            placeholder="Type your hypothesis…"
            style={{ flex:1, border:'none', background:'transparent', outline:'none',
              fontFamily:'var(--font-sans)', fontSize:'0.875rem', color:'var(--ink)' }} />
          <button onClick={() => send(val)} style={{ display:'flex', alignItems:'center', justifyContent:'center',
            width:34, height:34, borderRadius:8, background:'var(--accent)', color:'var(--accent-ink)',
            border:'none', cursor:'pointer', flexShrink:0 }}><Icon name="send" size={15}/></button>
        </div>
      </div>
    </div>
  );
}

/* ── Architecture node ──────────────────────────────────────────────────── */
function Node({ title, port, big, l, r, tone='ok', faded, onAdd, addLabel }) {
  const bd = faded ? 'var(--border-2)' : tone==='crit' ? 'var(--crit-line)' : tone==='ok' ? 'var(--ok-line)' : 'var(--border-2)';
  return (
    <div style={{ minWidth:132, padding:'11px 13px', borderRadius:12, background:'var(--surface)', border:`1px solid ${bd}`,
      boxShadow: tone==='crit' && !faded ? '0 0 0 3px var(--crit-soft)' : 'var(--shadow-sm)', opacity: faded?0.5:1, transition:'all var(--dur) var(--ease)' }}>
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'baseline', marginBottom: big?6:8 }}>
        <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.8125rem', fontWeight:600, color:'var(--ink)' }}>{title}</span>
        <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.5625rem', color:'var(--ink-4)' }}>{port}</span>
      </div>
      {big && <div style={{ fontFamily:'var(--font-mono)', fontSize:'1.0625rem', fontWeight:700, color:'var(--ink)', marginBottom:8, letterSpacing:'-0.02em', whiteSpace:'nowrap' }}>{big}</div>}
      {onAdd
        ? <button onClick={onAdd} style={{ fontFamily:'var(--font-mono)', fontSize:'0.75rem', color:'var(--accent)', background:'transparent', border:'none', cursor:'pointer', padding:0 }}>+ {addLabel}</button>
        : <div style={{ display:'flex', justifyContent:'space-between' }}>
            <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.5625rem', color: tone==='crit'?'var(--crit)':'var(--ink-4)' }}>{l}</span>
            <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.5625rem', color: tone==='crit'?'var(--crit)':'var(--ink-4)' }}>{r}</span>
          </div>}
    </div>
  );
}
function Edge({ label, active }) {
  return (
    <div style={{ display:'flex', flexDirection:'column', alignItems:'center', gap:3, flexShrink:0, minWidth:50 }}>
      <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.5625rem', color:'var(--ink-4)' }}>{label}</span>
      <div style={{ width:'100%', height:2, background: active?'var(--crit)':'var(--border-2)', borderRadius:2 }} />
    </div>
  );
}

function Architecture({ phase, redisAdded, onAddRedis, onMax }) {
  const crit = phase==='degraded';
  const fixed = phase==='fixed';
  const fa = { l:'uvicorn', r: fixed?'cache 92%':'no cache', tone: crit?'crit':'ok' };
  const pg = { l:'primary', r:'10M rows', tone: crit?'crit':'ok', big: crit?'94/100':fixed?'18/100':null };
  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%', minHeight:0 }}>
      {/* arch toolbar */}
      <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'10px 14px', borderBottom:'1px solid var(--border)', flexShrink:0 }}>
        <div style={{ display:'flex', alignItems:'center', gap:6 }}>
          <Btn kind="secondary" size="sm" icon="boxes" onClick={redisAdded?undefined:onAddRedis} style={redisAdded?{ opacity:0.5, cursor:'default' }:null}>Add</Btn>
        </div>
        <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.6875rem', color:'var(--ink-4)', whiteSpace:'nowrap' }}>add service to fix · × to remove</span>
      </div>
      {/* canvas */}
      <div style={{ flex:1, minHeight:0, position:'relative', overflow:'auto', background:'var(--bg)',
        backgroundImage:'radial-gradient(var(--border) 1px, transparent 1px)', backgroundSize:'22px 22px' }}>
        <div style={{ display:'flex', alignItems:'center', gap:4, padding:'34px 16px', flexWrap:'nowrap', justifyContent:'center', minHeight:'52%' }}>
          <Node title="Client" port=":443" big={`${phase==='idle'?'0':'2,300'} req/s`} l="p99 —" r="err —" tone="ok"/>
          <Edge label="HTTPS →" active={crit}/>
          <Node title="FastAPI" port=":8080" l={fa.l} r={fa.r} tone={fa.tone}/>
          <Edge label="all queries →" active={crit}/>
          <Node title="Postgres" port=":5432" big={pg.big} l={pg.l} r={pg.r} tone={pg.tone}/>
        </div>
        {/* redis node */}
        <div style={{ display:'flex', justifyContent:'center', marginTop:-10 }}>
          <Node title="Redis" port=":6379" faded={!redisAdded} tone={fixed?'ok':'ok'}
            l={redisAdded?'hit ratio':'cache'} r={fixed?'92.3%':'64MB'}
            onAdd={!redisAdded ? onAddRedis : null} addLabel="Add cache" />
        </div>
        {/* zoom controls */}
        <div style={{ position:'absolute', left:16, bottom:16, display:'flex', flexDirection:'column', gap:1, borderRadius:8, overflow:'hidden', border:'1px solid var(--border)', boxShadow:'var(--shadow-sm)' }}>
          {['+','−','⛶'].map(s => <button key={s} style={{ width:34, height:34, background:'var(--surface)', border:'none', borderBottom:'1px solid var(--border)', color:'var(--ink-3)', cursor:'pointer', fontFamily:'var(--font-mono)', fontSize:'1rem' }}>{s}</button>)}
        </div>
      </div>
      {/* status */}
      <div style={{ display:'flex', alignItems:'center', gap:8, padding:'8px 14px', borderTop:'1px solid var(--border)', flexShrink:0 }}>
        <Dot color={crit?'var(--crit)':fixed?'var(--ok)':'var(--ink-4)'} pulse={phase!=='idle'} />
        <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.6875rem', color:'var(--ink-4)', whiteSpace:'nowrap' }}>
          {phase==='idle'?'waiting for metrics…':crit?'pool exhausted · p99 847ms':'recovered · cache hit 92.3%'}</span>
      </div>
    </div>
  );
}

/* ── Session shell ──────────────────────────────────────────────────────── */
const STEPS = ['Baseline','Cache layer','Thundering herd','Hot key'];

function Session({ onBack, onScorecard }) {
  const [tab, setTab] = useS('editor');
  const [phase, setPhase] = useS('idle');     // idle | degraded | fixed
  const [step, setStep] = useS(0);
  const [boot, setBoot] = useS(-1);
  const [running, setRunning] = useS(false);
  const [redisAdded, setRedisAdded] = useS(false);
  const [load, setLoad] = useS(2300);
  const [cost, setCost] = useS(0.18);
  const [leftPct, setLeftPct] = useS(56);
  const [maxed, setMaxed] = useS(null);        // null | 'left' | 'right'
  const wrapRef = useR(null);
  const [lines, setLines] = useS([{ ts:'00:00', msg:'workspace ready · vehicle: url_shortener', t:'dim' }]);
  const add = (arr) => setLines(l => [...l, ...arr]);

  useE(() => { if (phase==='idle'||phase==='fixed') return; const id = setInterval(()=>setCost(c=>+(c+0.01).toFixed(2)), 700); return ()=>clearInterval(id); }, [phase]);

  const start = () => {
    if (running) return; setRunning(true); setBoot(0);
    BOOT.forEach((_,i) => setTimeout(()=>setBoot(i), i*450));
    setTimeout(()=>{ setBoot(BOOT.length);
      add([{ ts:'00:06', msg:`load: ${load.toLocaleString()} req/s →`, t:'dim' }, { ts:'00:09', msg:'WARN every read hitting postgres — no cache', t:'warn' }]);
    }, BOOT.length*450+200);
    setTimeout(()=>{ setPhase('degraded');
      add([{ ts:'00:12', msg:'CRIT pool exhausted 94/100 · p99 847ms', t:'crit' }]); setRunning(false);
    }, BOOT.length*450+900);
  };
  const addRedis = () => { setRedisAdded(true); add([{ ts:'--:--', msg:'redis service added to topology', t:'ok' }]); };
  const reload = () => {
    if (phase==='idle') { add([{ ts:'--:--', msg:'run the load first to see the baseline', t:'dim' }]); return; }
    if (!redisAdded) { add([{ ts:'--:--', msg:'still no cache layer — add Redis in the architecture panel', t:'warn' }]); setTab('editor'); return; }
    add([{ ts:'00:20', msg:'reloading app with cache-aside…', t:'dim' }]);
    setTimeout(()=>{ setPhase('fixed'); setStep(1);
      add([{ ts:'00:23', msg:'recovered — cache hit 92.3% · p99 38ms', t:'ok' }]); }, 700);
  };

  const showLeft = maxed!=='right';
  const showRight = maxed!=='left';
  const onDrag = (e) => {
    e.preventDefault();
    const move = (ev) => { const r = wrapRef.current.getBoundingClientRect();
      const pct = ((ev.clientX - r.left) / r.width) * 100; setLeftPct(Math.min(78, Math.max(28, pct))); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };

  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100vh', background:'var(--bg)' }}>
      {/* header */}
      <header style={{ position:'relative', display:'flex', alignItems:'center', justifyContent:'space-between', padding:'12px 20px', borderBottom:'1px solid var(--border)', flexShrink:0, background:'var(--surface)' }}>
        <div style={{ display:'flex', alignItems:'center', gap:10 }}>
          <Logo size={26} words={false} />
          <span style={{ fontFamily:'var(--font-sans)', fontWeight:700, fontSize:'1.05rem', letterSpacing:'-0.02em', color:'var(--ink)' }}>System<span style={{ color:'var(--accent)' }}>Craft</span></span>
          <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.8125rem', color:'var(--ink-4)', whiteSpace:'nowrap' }}>/ distributed systems trainer</span>
        </div>
        <ThemeToggle />
        <div style={{ position:'absolute', left:0, bottom:-1, height:2, width:`${(step+ (phase==='fixed'?1:0))/STEPS.length*100}%`, background:'var(--accent)', transition:'width var(--dur-slow) var(--ease)' }} />
      </header>

      {/* step bar */}
      <div style={{ display:'flex', alignItems:'center', gap:14, padding:'9px 20px', borderBottom:'1px solid var(--border)', background:'var(--surface)', flexShrink:0, overflowX:'auto' }}>
        <button onClick={onBack} style={{ display:'flex', alignItems:'center', gap:5, background:'transparent', border:'none', color:'var(--ink-3)', cursor:'pointer', fontFamily:'var(--font-mono)', fontSize:'0.75rem', flexShrink:0 }}><Icon name="chevronLeft" size={14}/>catalog</button>
        <div style={{ width:1, height:16, background:'var(--border)', flexShrink:0 }} />
        <div style={{ display:'flex', alignItems:'center', gap:4 }}>
          {STEPS.map((s,i) => (
            <React.Fragment key={s}>
              <div style={{ display:'flex', alignItems:'center', gap:7, opacity: i<=step?1:0.45, flexShrink:0 }}>
                <span style={{ width:18, height:18, borderRadius:'50%', display:'flex', alignItems:'center', justifyContent:'center', fontFamily:'var(--font-mono)', fontSize:'0.5625rem', fontWeight:600,
                  background: i<step?'var(--ok)':i===step?'var(--accent)':'var(--surface-3)', color: i<=step?'#fff':'var(--ink-3)' }}>{i<step?'✓':i+1}</span>
                <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.8125rem', fontWeight:i===step?600:400, color:i===step?'var(--ink)':'var(--ink-3)', whiteSpace:'nowrap' }}>{s}</span>
              </div>
              {i<STEPS.length-1 && <span style={{ width:18, height:1.5, background:'var(--border-2)', flexShrink:0 }} />}
            </React.Fragment>
          ))}
        </div>
        <div style={{ flex:1 }} />
        <div style={{ display:'flex', alignItems:'center', gap:10, flexShrink:0 }}>
          <Dot color={phase==='degraded'?'var(--crit)':'var(--ok)'} pulse />
          <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.75rem', color:'var(--ink-3)', padding:'3px 9px', border:'1px solid var(--border)', borderRadius:6 }}>${cost.toFixed(2)}</span>
          {phase==='fixed' && <Btn kind="primary" size="sm" iconRight="arrowRight" onClick={onScorecard}>Scorecard</Btn>}
        </div>
      </div>

      {/* mission strip */}
      <div style={{ display:'flex', alignItems:'center', gap:16, padding:'14px 20px', borderBottom:'1px solid var(--border)', background:'var(--surface)', flexShrink:0, borderLeft:'3px solid var(--accent)' }}>
        <span className="sc-label" style={{ flexShrink:0 }}>Mission</span>
        <span style={{ flex:1, fontFamily:'var(--font-sans)', fontSize:'1.0625rem', color:'var(--ink)', letterSpacing:'-0.01em' }}>Diagnose connection pool exhaustion, then add a Redis cache layer — cache hit ratio must exceed 85%.</span>
        <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.75rem', color:'var(--ink-3)', padding:'6px 12px', borderRadius:8, border:'1px solid var(--border)', background:'var(--surface-2)', flexShrink:0, whiteSpace:'nowrap' }}>fix · cache aside</span>
      </div>

      {/* load bar */}
      <div style={{ display:'flex', alignItems:'center', gap:16, padding:'10px 20px', borderBottom:'1px solid var(--border)', background:'var(--surface)', flexShrink:0, overflowX:'auto' }}>
        <span className="sc-label" style={{ flexShrink:0 }}>Load</span>
        <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.95rem', fontWeight:600, color:'var(--ink)', padding:'5px 11px', borderRadius:7, border:'1px solid var(--border)', background:'var(--surface-2)', flexShrink:0, whiteSpace:'nowrap', display:'inline-flex', alignItems:'baseline', gap:5, width:120, boxSizing:'border-box' }}><span style={{ flex:1, textAlign:'right', fontVariantNumeric:'tabular-nums' }}>{load.toLocaleString()}</span><span style={{ fontSize:'0.625rem', color:'var(--ink-4)' }}>req/s</span></span>
        <input type="range" min="200" max="8000" step="100" value={load} onChange={e=>setLoad(+e.target.value)}
          style={{ width:150, accentColor:'var(--accent)', flexShrink:0 }} />
        <Btn kind="primary" size="sm" icon="play" onClick={start}>{running?'starting…':'Start'}</Btn>
        <div style={{ width:1, height:18, background:'var(--border)', flexShrink:0 }} />
        <div style={{ display:'flex', alignItems:'center', gap:16, flexShrink:0 }}>
          {BOOT.map((b,i) => (
            <span key={b} style={{ display:'flex', alignItems:'center', gap:6, opacity: boot>=i?1:0.4 }}>
              <Dot color={boot>i?'var(--ok)':boot===i?'var(--accent)':'var(--ink-4)'} pulse={boot===i} />
              <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.75rem', color: boot>=i?'var(--ink-3)':'var(--ink-4)', whiteSpace:'nowrap' }}>{b}</span>
            </span>
          ))}
        </div>
      </div>

      {/* dock */}
      <div ref={wrapRef} style={{ flex:1, minHeight:0, display:'flex', padding:10, gap:0 }}>
        {/* left dock */}
        {showLeft && (
        <div style={{ width: showRight?`${leftPct}%`:'100%', minWidth:0, display:'flex', flexDirection:'column', background:'var(--surface)', border:'1px solid var(--border)', borderRadius:'var(--radius-lg)', overflow:'hidden', boxShadow:'var(--shadow-sm)' }}>
          <div style={{ display:'flex', alignItems:'stretch', borderBottom:'1px solid var(--border)', background:'var(--surface-2)', flexShrink:0 }}>
            <div style={{ display:'flex', flex:1, overflowX:'auto' }}>
              {TABS.map(t => <TabBtn key={t.id} t={t} active={tab===t.id} onClick={()=>setTab(t.id)} />)}
            </div>
            <DockBtns onMax={()=>setMaxed(maxed==='left'?null:'left')} />
          </div>
          <div style={{ flex:1, minHeight:0 }}>
            {tab==='editor'  && <Editor phase={phase} redisAdded={redisAdded} onReload={reload} />}
            {tab==='console' && <ConsoleBody lines={lines} phase={phase} redisAdded={redisAdded} />}
            {tab==='tutor'   && <TutorBody phase={phase} />}
          </div>
        </div>)}

        {/* splitter */}
        {showLeft && showRight && (
          <div onPointerDown={onDrag} style={{ width:10, cursor:'col-resize', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
            <div style={{ width:3, height:36, borderRadius:3, background:'var(--border-2)' }} />
          </div>
        )}

        {/* right dock */}
        {showRight && (
        <div style={{ flex:1, minWidth:0, display:'flex', flexDirection:'column', background:'var(--surface)', border:'1px solid var(--border)', borderRadius:'var(--radius-lg)', overflow:'hidden', boxShadow:'var(--shadow-sm)' }}>
          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', borderBottom:'1px solid var(--border)', background:'var(--surface-2)', flexShrink:0 }}>
            <div style={{ display:'flex', alignItems:'center', gap:9, padding:'9px 16px' }}>
              <span style={{ width:20, height:20, borderRadius:'50%', border:'1.5px solid var(--warn)', color:'var(--warn)', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}><Icon name="boxes" size={11} stroke={2} /></span>
              <span style={{ lineHeight:1.15 }}>
                <span style={{ display:'block', fontFamily:'var(--font-mono)', fontSize:'0.8125rem', fontWeight:600, color:'var(--ink)' }}>Architecture</span>
                <span style={{ display:'block', fontFamily:'var(--font-mono)', fontSize:'0.5625rem', color:'var(--warn)' }}>Diagnose</span>
              </span>
            </div>
            <DockBtns onMax={()=>setMaxed(maxed==='right'?null:'right')} />
          </div>
          <div style={{ flex:1, minHeight:0 }}>
            <Architecture phase={phase} redisAdded={redisAdded} onAddRedis={addRedis} />
          </div>
        </div>)}
      </div>
    </div>
  );
}

Object.assign(window, { Session });
