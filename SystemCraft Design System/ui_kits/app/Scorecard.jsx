/* SystemCraft UI kit — Scorecard (run-complete summary). */
function Scorecard({ onBack, onRestart }) {
  const deltas = [
    { k:'p99 latency', before:'847ms', after:'38ms', good:true },
    { k:'error rate',  before:'3.2%',  after:'0.0%', good:true },
    { k:'db conns',    before:'94/100',after:'18/100', good:true },
    { k:'cache hit',   before:'—',     after:'92.3%', good:true },
  ];
  const concepts = [
    { name:'Cache-Aside', at:'00:42', ok:true },
    { name:'TTL Jitter', at:'01:58', ok:true },
    { name:'Thundering Herd', at:'02:14', ok:true },
    { name:'Connection Pooling', at:'02:40', ok:false },
  ];
  const nextUps = window.SC_DATA.concepts.filter(c => ['hot-key','token-bucket','idempotency'].includes(c.id));
  return (
    <div style={{ minHeight:'100vh', background:'var(--bg)' }}>
      <header style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'14px clamp(20px,5vw,64px)',
        borderBottom:'1px solid var(--border)', background:'var(--surface)' }}>
        <button onClick={onBack} style={{ display:'flex', alignItems:'center', gap:5, background:'transparent', border:'none',
          color:'var(--ink-3)', cursor:'pointer', fontFamily:'var(--font-mono)', fontSize:'0.75rem' }}><Icon name="chevronLeft" size={15}/>catalog</button>
        <ThemeToggle />
      </header>

      <main style={{ maxWidth:880, margin:'0 auto', padding:'clamp(36px,6vw,64px) clamp(20px,5vw,40px)' }}>
        <div style={{ display:'inline-flex', alignItems:'center', gap:8, padding:'5px 11px', borderRadius:'var(--radius-pill)',
          background:'var(--ok-soft)', border:'1px solid var(--ok-line)', marginBottom:18 }}>
          <Icon name="check" size={14} style={{ color:'var(--ok)' }} /><span className="sc-label" style={{ color:'var(--ok)', letterSpacing:'0.06em', whiteSpace:'nowrap' }}>run complete</span>
        </div>
        <h1 className="sc-h1" style={{ marginBottom:10 }}>You diagnosed thundering herd.</h1>
        <p className="sc-body" style={{ fontSize:'1.0625rem', maxWidth:600, marginBottom:36 }}>
          A cache layer won't save you when every key expires at once. You added TTL jitter and let one request rebuild
          while the rest served stale — the pool drained and p99 recovered.
        </p>

        {/* score header */}
        <div style={{ display:'flex', gap:14, flexWrap:'wrap', marginBottom:28 }}>
          <div className="sc-card" style={{ flex:'1 1 200px', padding:'20px 22px', display:'flex', alignItems:'center', justifyContent:'space-between' }}>
            <div><div className="sc-label" style={{ marginBottom:6 }}>Score</div><div style={{ fontFamily:'var(--font-mono)', fontWeight:700, fontSize:'2.4rem', color:'var(--ink)', letterSpacing:'-0.02em' }}>94<span style={{ color:'var(--ink-4)', fontSize:'1.2rem' }}>/100</span></div></div>
            <div style={{ width:54, height:54, borderRadius:'50%', background:'conic-gradient(var(--ok) 94%, var(--surface-3) 0)',
              display:'flex', alignItems:'center', justifyContent:'center' }}>
              <div style={{ width:40, height:40, borderRadius:'50%', background:'var(--surface)', display:'flex', alignItems:'center', justifyContent:'center', color:'var(--ok)' }}><Icon name="check" size={18}/></div>
            </div>
          </div>
          <div className="sc-card" style={{ flex:'1 1 200px', padding:'20px 22px' }}>
            <div className="sc-label" style={{ marginBottom:6 }}>Tier ladder</div>
            <div style={{ display:'flex', alignItems:'center', gap:8 }}>
              <Tier tier="T1" /><span style={{ color:'var(--ink-4)' }}>→</span><Tier tier="T2" /><span style={{ color:'var(--ink-4)' }}>→</span><Tier tier="T3" />
              <span className="sc-meta" style={{ marginLeft:6 }}>cleared to T3</span>
            </div>
            <p className="sc-body-sm" style={{ margin:'10px 0 0' }}>12 tutor turns · 1 hint · 2 fix attempts</p>
          </div>
        </div>

        {/* metric deltas */}
        <div className="sc-label" style={{ marginBottom:12 }}>Before → after</div>
        <div className="sc-card" style={{ overflow:'hidden', marginBottom:32 }}>
          {deltas.map((d,i) => (
            <div key={d.k} style={{ display:'flex', alignItems:'center', padding:'14px 20px', borderBottom: i<deltas.length-1?'1px solid var(--border)':'none' }}>
              <span style={{ flex:1, fontFamily:'var(--font-mono)', fontSize:'0.75rem', textTransform:'uppercase', letterSpacing:'0.06em', color:'var(--ink-3)' }}>{d.k}</span>
              <span className="sc-metric" style={{ color:'var(--ink-4)', textDecoration:'line-through' }}>{d.before}</span>
              <Icon name="arrowRight" size={15} style={{ color:'var(--ink-4)', margin:'0 14px' }} />
              <span className="sc-metric" style={{ color:'var(--ok)' }}>{d.after}</span>
            </div>
          ))}
        </div>

        {/* concepts touched */}
        <div className="sc-label" style={{ marginBottom:12 }}>Concepts touched</div>
        <div style={{ display:'flex', flexWrap:'wrap', gap:10, marginBottom:32 }}>
          {concepts.map(c => (
            <div key={c.name} className="sc-card" style={{ display:'flex', alignItems:'center', gap:10, padding:'11px 14px', boxShadow:'var(--shadow-xs)' }}>
              <span style={{ color: c.ok?'var(--ok)':'var(--ink-4)' }}><Icon name={c.ok?'check':'x'} size={15}/></span>
              <span className="sc-body-sm" style={{ color:'var(--ink)', fontWeight:500 }}>{c.name}</span>
              <span className="sc-meta">{c.at}</span>
            </div>
          ))}
        </div>

        {/* next up */}
        <div className="sc-label" style={{ marginBottom:12 }}>Practice next</div>
        <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill,minmax(240px,1fr))', gap:12, marginBottom:40 }}>
          {nextUps.map(c => (
            <div key={c.id} className="sc-card" style={{ padding:15, display:'flex', flexDirection:'column', gap:8 }}>
              <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}><Tier tier={c.tier}/><Icon name="arrowRight" size={14} style={{ color:'var(--ink-4)' }}/></div>
              <div className="sc-card-title" style={{ fontSize:'0.9375rem' }}>{c.title}</div>
              <div className="sc-body-sm">{c.desc}</div>
            </div>
          ))}
        </div>

        <div style={{ display:'flex', gap:12, flexWrap:'wrap' }}>
          <Btn kind="primary" size="lg" icon="refresh" onClick={onRestart}>Run it again</Btn>
          <Btn kind="secondary" size="lg" iconRight="arrowRight" onClick={onBack}>Back to catalog</Btn>
        </div>
      </main>
    </div>
  );
}

Object.assign(window, { Scorecard });
