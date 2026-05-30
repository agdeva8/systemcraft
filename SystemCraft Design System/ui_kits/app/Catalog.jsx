/* SystemCraft UI kit — Catalog / landing screen. */
const { useState: useStateCat } = React;

function Header({ onStart }) {
  return (
    <header style={{ position:'sticky', top:0, zIndex:20, display:'flex', alignItems:'center', justifyContent:'space-between',
      padding:'14px clamp(20px,5vw,64px)', background:'color-mix(in srgb, var(--bg) 88%, transparent)',
      backdropFilter:'blur(10px)', borderBottom:'1px solid var(--border)' }}>
      <Logo size={30} />
      <nav style={{ display:'flex', alignItems:'center', gap:'clamp(10px,2vw,28px)' }}>
        {['Concepts','Technologies','Docs'].map(l =>
          <a key={l} href="#" onClick={e=>e.preventDefault()} style={{ fontFamily:'var(--font-sans)', fontSize:'0.875rem',
            fontWeight:500, color:'var(--ink-3)', textDecoration:'none' }}
            onMouseEnter={e=>e.target.style.color='var(--ink)'} onMouseLeave={e=>e.target.style.color='var(--ink-3)'}>{l}</a>)}
        <ThemeToggle />
        <Btn kind="primary" size="sm" onClick={onStart}>Start learning</Btn>
      </nav>
    </header>
  );
}

/* ── Mini architecture viz for hero ─────────────────────────────────────── */
function HeroDiagram() {
  const nodeStyle = (tone) => ({
    padding:'7px 18px', borderRadius:8, background:'var(--surface)',
    border:`1px solid ${tone==='crit'?'var(--crit-line)':'var(--ok-line)'}`,
    fontFamily:'var(--font-mono)', fontSize:'0.75rem', fontWeight:500, color:'var(--ink)',
    boxShadow: tone==='crit'?'0 0 0 2px var(--crit-soft)':'var(--shadow-xs)',
    textAlign:'center', whiteSpace:'nowrap',
  });
  const statusStyle = (tone) => ({
    fontFamily:'var(--font-mono)', fontSize:'0.5625rem', fontWeight:600, textTransform:'uppercase',
    letterSpacing:'0.06em', marginTop:4, textAlign:'center',
    color: tone==='ok'?'var(--ok)':tone==='crit'?'var(--crit)':'var(--ink-4)',
  });
  const arrow = { fontFamily:'var(--font-mono)', fontSize:'0.625rem', color:'var(--crit)', margin:'0 2px' };
  const metricTile = (label, value) => ({
    flex:1, padding:'10px 14px', background:'var(--surface)', border:'1px solid var(--border)',
    borderRadius:10, textAlign:'center',
  });
  return (
    <div style={{ width:'100%', maxWidth:420, padding:18, background:'var(--surface-2)', border:'1px solid var(--border)',
      borderRadius:'var(--radius-xl)', boxShadow:'var(--shadow-md)', flexShrink:0 }}>
      {/* header */}
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:16 }}>
        <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.6875rem', color:'var(--ink-3)' }}>url_shortener · state0_baseline</span>
        <div style={{ display:'flex', alignItems:'center', gap:6 }}>
          <Dot color="var(--crit)" pulse />
          <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.5625rem', fontWeight:600, letterSpacing:'0.06em',
            textTransform:'uppercase', color:'var(--crit)' }}>degraded</span>
        </div>
      </div>
      {/* nodes */}
      <div style={{ display:'flex', alignItems:'center', justifyContent:'center', gap:6, marginBottom:6 }}>
        <div style={{ display:'flex', flexDirection:'column', alignItems:'center' }}>
          <div style={nodeStyle('ok')}>client</div>
          <div style={statusStyle('ok')}>healthy</div>
        </div>
        <span style={arrow}>→</span>
        <div style={{ display:'flex', flexDirection:'column', alignItems:'center' }}>
          <div style={nodeStyle('ok')}>app</div>
          <div style={statusStyle('dim')}>nominal</div>
        </div>
        <span style={{ ...arrow, color:'var(--crit)' }}>→</span>
        <div style={{ display:'flex', flexDirection:'column', alignItems:'center' }}>
          <div style={nodeStyle('crit')}>postgres</div>
          <div style={statusStyle('crit')}>critical</div>
        </div>
      </div>
      {/* metrics */}
      <div style={{ display:'flex', gap:6, marginTop:14 }}>
        <div style={metricTile()}>
          <div className="sc-label" style={{ fontSize:'0.5625rem', marginBottom:4 }}>P99 Latency</div>
          <div style={{ fontFamily:'var(--font-mono)', fontWeight:700, fontSize:'1.15rem', color:'var(--crit)', letterSpacing:'-0.02em' }}>847ms</div>
        </div>
        <div style={metricTile()}>
          <div className="sc-label" style={{ fontSize:'0.5625rem', marginBottom:4 }}>Connections</div>
          <div style={{ fontFamily:'var(--font-mono)', fontWeight:700, fontSize:'1.15rem', color:'var(--crit)', letterSpacing:'-0.02em' }}>94/100</div>
        </div>
        <div style={metricTile()}>
          <div className="sc-label" style={{ fontSize:'0.5625rem', marginBottom:4 }}>Error Rate</div>
          <div style={{ fontFamily:'var(--font-mono)', fontWeight:700, fontSize:'1.15rem', color:'var(--warn)', letterSpacing:'-0.02em' }}>3.2%</div>
        </div>
      </div>
    </div>
  );
}

function Hero({ onStart }) {
  const D = window.SC_DATA;
  return (
    <section style={{ position:'relative', padding:'clamp(48px,8vw,96px) clamp(20px,5vw,64px) clamp(40px,6vw,72px)', background:'var(--wash)' }}>
      <div style={{ display:'flex', alignItems:'center', gap:'clamp(32px,5vw,64px)', flexWrap:'wrap' }}>
        {/* left text */}
        <div style={{ flex:'1 1 400px', minWidth:0 }}>
          <div style={{ display:'inline-flex', alignItems:'center', gap:8, padding:'5px 11px', borderRadius:'var(--radius-pill)',
            background:'var(--surface)', border:'1px solid var(--border)', boxShadow:'var(--shadow-xs)', marginBottom:24 }}>
            <Dot color="var(--ok)" pulse /><span className="sc-label" style={{ letterSpacing:'0.06em', whiteSpace:'nowrap' }}>live infrastructure</span>
          </div>
          <h1 className="sc-display" style={{ fontSize:'clamp(2.4rem,6vw,4rem)', marginBottom:20 }}>
            Practice the systems<br/>behind the systems.
          </h1>
          <p className="sc-body" style={{ fontSize:'1.125rem', maxWidth:560, marginBottom:32 }}>
            Boot genuinely broken infrastructure. Watch real metrics turn red.
            Form a hypothesis, fix real code, and verify the fix holds.
          </p>
          <div style={{ display:'flex', gap:12, flexWrap:'wrap', alignItems:'center' }}>
            <Btn kind="primary" size="lg" iconRight="arrowRight" onClick={onStart}>Start learning</Btn>
            <span className="sc-meta" style={{ marginLeft:6 }}>{D.concepts.length} concepts · {D.scenarios.length} scenarios · no setup needed</span>
          </div>
        </div>
        {/* right diagram */}
        <div style={{ flex:'0 1 420px', display:'flex', justifyContent:'center' }}>
          <HeroDiagram />
        </div>
      </div>
    </section>
  );
}

function LoopStrip() {
  const loop = window.SC_DATA.loop;
  return (
    <section style={{ padding:'0 clamp(20px,5vw,64px) clamp(40px,6vw,64px)' }}>
      <div style={{ display:'flex', alignItems:'center', gap:0, padding:'14px clamp(12px,2vw,20px)',
        background:'var(--surface)', border:'1px solid var(--border)', borderRadius:'var(--radius-lg)',
        boxShadow:'var(--shadow-xs)', overflowX:'auto' }}>
        {loop.map((s,i) => (
          <React.Fragment key={s.n}>
            <div style={{ display:'flex', alignItems:'center', gap:7, flexShrink:0 }}>
              <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.6875rem', fontWeight:600, color:'var(--accent)',
                width:22, height:22, borderRadius:'50%', background:'var(--accent-soft)', border:'1px solid var(--accent-line)',
                display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>{s.n}</span>
              <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.75rem', fontWeight:500, color:'var(--ink-2)', whiteSpace:'nowrap' }}>{s.label}</span>
            </div>
            {i < loop.length-1 && <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.6875rem', color:'var(--ink-4)', margin:'0 10px', flexShrink:0 }}>→</span>}
          </React.Fragment>
        ))}
      </div>
    </section>
  );
}

function ConceptCard({ c, onOpen }) {
  const [hover, setHover] = useStateCat(false);
  const soon = c.soon;
  return (
    <button onClick={() => !soon && onOpen(c)} onMouseEnter={()=>setHover(true)} onMouseLeave={()=>setHover(false)}
      style={{ textAlign:'left', cursor: soon?'default':'pointer', display:'flex', flexDirection:'column', gap:9, padding:16,
        background:'var(--surface)', border:`1px solid ${hover && !soon?'var(--accent-line)':'var(--border)'}`,
        borderRadius:'var(--radius-lg)', boxShadow: hover && !soon?'var(--shadow-md)':'var(--shadow-sm)',
        transform: hover && !soon?'translateY(-2px)':'none', transition:'all var(--dur) var(--ease)',
        opacity: soon?0.7:1 }}>
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
        <Tier tier={c.tier} />
        <div style={{ display:'flex', alignItems:'center', gap:6 }}>
          {soon && <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.5625rem', color:'var(--ink-4)', letterSpacing:'0.04em' }}>Soon</span>}
          <Icon name="arrowRight" size={15} style={{ color: hover && !soon?'var(--accent)':'var(--ink-4)' }} />
        </div>
      </div>
      <div className="sc-card-title">{c.title}</div>
      <div className="sc-body-sm" style={{ flex:1 }}>{c.desc}</div>
      <div style={{ display:'flex', gap:6, paddingTop:10, borderTop:'1px solid var(--border)', flexWrap:'wrap' }}>
        {c.tech.map(t => <Tag key={t} tech={t} />)}
      </div>
    </button>
  );
}

function TechCard({ t, onOpen }) {
  const [hover, setHover] = useStateCat(false);
  return (
    <button onClick={()=>onOpen(t)} onMouseEnter={()=>setHover(true)} onMouseLeave={()=>setHover(false)}
      style={{ textAlign:'left', cursor:'pointer', display:'flex', flexDirection:'column', gap:14, padding:18,
        background:'var(--surface)', border:`1px solid ${hover?'var(--accent-line)':'var(--border)'}`,
        borderRadius:'var(--radius-lg)', boxShadow: hover?'var(--shadow-md)':'var(--shadow-sm)',
        transform: hover?'translateY(-2px)':'none', transition:'all var(--dur) var(--ease)' }}>
      <div style={{ display:'flex', gap:12, alignItems:'center' }}>
        <div style={{ width:38, height:38, borderRadius:11, background:'var(--accent-soft)', border:'1px solid var(--accent-line)',
          display:'flex', alignItems:'center', justifyContent:'center' }}>
          <span style={{ width:11, height:11, borderRadius:'50%', background:`var(--tech-${t.tech})` }} />
        </div>
        <div>
          <div className="sc-card-title" style={{ fontSize:'1.05rem' }}>{t.name}</div>
          <div className="sc-body-sm" style={{ marginTop:1 }}>{t.tagline}</div>
        </div>
      </div>
      <div style={{ display:'flex', flexDirection:'column', gap:8 }}>
        {t.facts.map((f,i) => (
          <div key={i} style={{ display:'flex', gap:9 }}>
            <span style={{ width:5, height:5, borderRadius:'50%', background:`var(--tech-${t.tech})`, marginTop:8, flexShrink:0 }} />
            <span className="sc-body-sm" style={{ color:'var(--ink-2)' }}>{f}</span>
          </div>
        ))}
      </div>
      <div style={{ fontFamily:'var(--font-mono)', fontSize:'0.75rem', color:'var(--accent)', background:'var(--accent-soft)',
        border:'1px solid var(--accent-line)', borderRadius:10, padding:'9px', textAlign:'center' }}>
        Practice → {t.count} concepts
      </div>
    </button>
  );
}

function ScenarioCard({ s, onOpen }) {
  const [hover, setHover] = useStateCat(false);
  return (
    <button onClick={()=>onOpen(s)} onMouseEnter={()=>setHover(true)} onMouseLeave={()=>setHover(false)}
      style={{ textAlign:'left', cursor:'pointer', display:'flex', flexDirection:'column', gap:8, padding:16,
        background:'var(--surface)', border:`1px solid ${hover?'var(--accent-line)':'var(--border)'}`,
        borderRadius:'var(--radius-lg)', boxShadow: hover?'var(--shadow-md)':'var(--shadow-sm)',
        transform: hover?'translateY(-2px)':'none', transition:'all var(--dur) var(--ease)' }}>
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
        <div className="sc-card-title">{s.name}</div><Tier tier={s.tier} />
      </div>
      <div className="sc-body-sm" style={{ flex:1 }}>{s.desc}</div>
      <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', paddingTop:10, borderTop:'1px solid var(--border)' }}>
        <span className="sc-meta">vehicle: {s.vehicle}</span>
        <div style={{ display:'flex', gap:6 }}>{s.tech.map(t => <Tag key={t} tech={t} />)}</div>
      </div>
    </button>
  );
}

/* ── Tier legend ────────────────────────────────────────────────────────── */
function TierLegend() {
  const items = [
    { tier:'T1', label:'Beginner', cls:'sc-badge--t1' },
    { tier:'T2', label:'Intermediate', cls:'sc-badge--t2' },
    { tier:'T3', label:'Advanced', cls:'sc-badge--t3' },
  ];
  return (
    <div style={{ display:'flex', alignItems:'center', gap:14 }}>
      {items.map(i => (
        <div key={i.tier} style={{ display:'flex', alignItems:'center', gap:5 }}>
          <span style={{ width:7, height:7, borderRadius:'50%',
            background: i.tier==='T1'?'var(--ok)':i.tier==='T2'?'var(--warn)':'var(--accent)' }} />
          <span style={{ fontFamily:'var(--font-mono)', fontSize:'0.6875rem', color:'var(--ink-4)', whiteSpace:'nowrap' }}>{i.tier} = {i.label}</span>
        </div>
      ))}
    </div>
  );
}

/* ── Grouped concept view ───────────────────────────────────────────────── */
function GroupedConcepts({ onStart, searchQ }) {
  const D = window.SC_DATA;
  const q = searchQ.toLowerCase();
  const filtered = q ? D.concepts.filter(c =>
    c.title.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q) || c.tech.some(t=>t.includes(q)) || c.shelf.toLowerCase().includes(q)
  ) : D.concepts;

  /* group by shelf, preserving shelf order */
  const groups = [];
  D.shelves.forEach(shelf => {
    const items = filtered.filter(c => c.shelf === shelf.title);
    if (items.length > 0) groups.push({ shelf, items });
  });

  if (filtered.length === 0) {
    return <div style={{ padding:'40px 0', textAlign:'center' }}>
      <span className="sc-body-sm">No concepts match "{searchQ}"</span>
    </div>;
  }

  return (
    <div style={{ display:'flex', flexDirection:'column', gap:36 }}>
      {groups.map(g => (
        <div key={g.shelf.id}>
          <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-end', marginBottom:14 }}>
            <div>
              <h3 style={{ fontFamily:'var(--font-sans)', fontWeight:700, fontSize:'1.25rem', color:'var(--ink)',
                letterSpacing:'-0.02em', margin:0, display:'flex', alignItems:'center', gap:8 }}>
                <span style={{ width:3, height:20, borderRadius:2, background:'var(--accent)', flexShrink:0 }} />
                {g.shelf.title}
              </h3>
              <p className="sc-body-sm" style={{ margin:'4px 0 0 11px' }}>{g.shelf.sub}</p>
            </div>
            <span className="sc-meta" style={{ flexShrink:0 }}>{g.items.length} concepts</span>
          </div>
          <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill,minmax(248px,1fr))', gap:14 }}>
            {g.items.map(c => <ConceptCard key={c.id} c={c} onOpen={onStart} />)}
          </div>
        </div>
      ))}
    </div>
  );
}

function Catalog({ onStart }) {
  const D = window.SC_DATA;
  const [tab, setTab] = useStateCat('concept');
  const [searchQ, setSearchQ] = useStateCat('');
  const tabs = [['concept','By Concept'],['scenario','By Scenario'],['technology','By Technology']];
  return (
    <div style={{ minHeight:'100%', background:'var(--bg)' }}>
      <Header onStart={onStart} />
      <Hero onStart={onStart} />
      <LoopStrip />
      <section style={{ padding:'8px clamp(20px,5vw,64px) clamp(64px,8vw,96px)' }}>
        {/* tab bar + search + legend */}
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', flexWrap:'wrap', gap:14, marginBottom:24 }}>
          <div style={{ display:'flex', gap:3, padding:3, background:'var(--surface-2)', border:'1px solid var(--border)', borderRadius:'var(--radius-md)' }}>
            {tabs.map(([id,label]) => (
              <button key={id} onClick={()=>{ setTab(id); setSearchQ(''); }} style={{ fontFamily:'var(--font-sans)', fontSize:'0.8125rem', fontWeight:600,
                padding:'7px 14px', borderRadius:7, border:'none', cursor:'pointer', transition:'all var(--dur) var(--ease)', whiteSpace:'nowrap',
                background: tab===id?'var(--surface)':'transparent', color: tab===id?'var(--ink)':'var(--ink-3)',
                boxShadow: tab===id?'var(--shadow-xs)':'none' }}>{label}</button>
            ))}
          </div>
          <div style={{ display:'flex', alignItems:'center', gap:16, flexWrap:'wrap' }}>
            {tab==='concept' && (
              <div style={{ display:'flex', alignItems:'center', gap:6, padding:'5px 10px', borderRadius:8,
                border:'1px solid var(--border)', background:'var(--surface)', width:200 }}>
                <Icon name="search" size={14} style={{ color:'var(--ink-4)', flexShrink:0 }} />
                <input value={searchQ} onChange={e=>setSearchQ(e.target.value)} placeholder="Search concepts…"
                  style={{ flex:1, border:'none', background:'transparent', outline:'none',
                    fontFamily:'var(--font-mono)', fontSize:'0.75rem', color:'var(--ink)', minWidth:0 }} />
                {searchQ && <button onClick={()=>setSearchQ('')} style={{ background:'transparent', border:'none',
                  cursor:'pointer', color:'var(--ink-4)', padding:0, display:'flex' }}><Icon name="x" size={12}/></button>}
              </div>
            )}
            <TierLegend />
            <span className="sc-meta">{D.concepts.length} concepts · {D.shelves.length} groups</span>
          </div>
        </div>

        {tab==='concept' && <GroupedConcepts onStart={onStart} searchQ={searchQ} />}

        {tab==='scenario' && (
          <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill,minmax(280px,1fr))', gap:14 }}>
            {D.scenarios.map(s => <ScenarioCard key={s.id} s={s} onOpen={onStart} />)}
          </div>
        )}
        {tab==='technology' && (
          <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill,minmax(320px,1fr))', gap:14 }}>
            {D.technologies.map(t => <TechCard key={t.id} t={t} onOpen={onStart} />)}
          </div>
        )}
      </section>
    </div>
  );
}

Object.assign(window, { Catalog });
