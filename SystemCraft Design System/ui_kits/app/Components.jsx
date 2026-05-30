/* SystemCraft UI kit — shared primitives. Exported to window for cross-file use. */
const { useState, useEffect, useRef } = React;

/* ── Icons: minimal inline Lucide-style line set (1.8 stroke) ───────────── */
function Icon({ name, size = 18, stroke = 1.8, style }) {
  const p = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: stroke, strokeLinecap: 'round', strokeLinejoin: 'round', style };
  const paths = {
    boxes:        <><path d="M12 3 4 7l8 4 8-4-8-4Z"/><path d="M4 12l8 4 8-4"/><path d="M4 17l8 4 8-4"/></>,
    layers:       <><rect x="3" y="4" width="18" height="6" rx="1.5"/><rect x="3" y="14" width="18" height="6" rx="1.5"/></>,
    activity:     <path d="M3 12h3l3 8 4-16 3 8h5"/>,
    search:       <><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></>,
    terminal:     <><path d="m5 8 4 4-4 4"/><path d="M12 16h7"/></>,
    code:         <><path d="m9 8-4 4 4 4"/><path d="m15 8 4 4-4 4"/></>,
    play:         <path d="M7 5v14l11-7-11-7Z"/>,
    sparkles:     <><path d="M12 4l1.6 4.4L18 10l-4.4 1.6L12 16l-1.6-4.4L6 10l4.4-1.6L12 4Z"/><path d="M19 15l.7 1.8L21.5 17l-1.8.7L19 19.5l-.7-1.8L16.5 17l1.8-.7L19 15Z"/></>,
    send:         <><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4 20-7Z"/></>,
    sun:          <><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2M12 20v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M2 12h2M20 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/></>,
    moon:         <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z"/>,
    arrowRight:   <path d="M5 12h14M13 6l6 6-6 6"/>,
    arrowUpRight: <path d="M7 17 17 7M8 7h9v9"/>,
    check:        <path d="m5 12 4.5 4.5L19 7"/>,
    refresh:      <><path d="M21 8a8 8 0 1 0 .5 5"/><path d="M21 3v5h-5"/></>,
    chevronLeft:  <path d="m14 6-6 6 6 6"/>,
    zap:          <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>,
    gauge:        <><path d="M12 14 16 9"/><path d="M3.5 16a9 9 0 1 1 17 0"/></>,
    x:            <path d="M6 6l12 12M18 6 6 18"/>,
  };
  return <svg {...p}>{paths[name] || null}</svg>;
}

/* ── Brand mark + wordmark ──────────────────────────────────────────────── */
function Logo({ size = 30, words = true }) {
  const r = size * 0.29;
  return (
    <div style={{ display:'flex', alignItems:'center', gap: 10 }}>
      <div style={{ width:size, height:size, borderRadius:r, background:'var(--accent)',
        boxShadow:'var(--shadow-accent)', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
        <svg width={size*0.58} height={size*0.58} viewBox="0 0 20 20" fill="none">
          <circle cx="10" cy="4" r="2.2" fill="var(--accent-ink)"/>
          <circle cx="4" cy="15" r="2.2" fill="var(--accent-ink)"/>
          <circle cx="16" cy="15" r="2.2" fill="var(--accent-ink)"/>
          <path d="M10 4L4 15M10 4l6 11M4 15h12" stroke="var(--accent-ink)" strokeWidth="1.4" strokeOpacity="0.62"/>
        </svg>
      </div>
      {words && <div style={{ fontFamily:'var(--font-sans)', fontWeight:700, fontSize:size*0.6,
        letterSpacing:'-0.03em', color:'var(--ink)' }}>System<span style={{color:'var(--accent)'}}>Craft</span></div>}
    </div>
  );
}

/* ── Buttons ────────────────────────────────────────────────────────────── */
function Btn({ kind = 'primary', children, onClick, icon, iconRight, style, size='md' }) {
  const sizes = { sm:{ padding:'7px 12px', fontSize:'0.8125rem' }, md:{ padding:'9px 16px', fontSize:'0.875rem' }, lg:{ padding:'12px 22px', fontSize:'0.9375rem' } };
  return <button className={`sc-btn sc-btn--${kind}`} onClick={onClick} style={{ ...sizes[size], ...style }}>
    {icon && <Icon name={icon} size={16} />}{children}{iconRight && <Icon name={iconRight} size={16} />}
  </button>;
}

/* ── Tech tag + tier badge ──────────────────────────────────────────────── */
function Tag({ tech }) { return <span className="sc-tag" data-tech={tech}>{tech}</span>; }
function Tier({ tier }) {
  const cls = { T1:'sc-badge--t1', T2:'sc-badge--t2', T3:'sc-badge--t3' }[tier] || '';
  return <span className={`sc-badge ${cls}`}>{tier}</span>;
}

/* ── Theme toggle (segmented sun/moon) ──────────────────────────────────── */
function ThemeToggle() {
  const [theme, setTheme] = useState(() => document.documentElement.getAttribute('data-theme') || 'light');
  const apply = (t) => { document.documentElement.setAttribute('data-theme', t); try{localStorage.setItem('sc-theme', t)}catch(e){}; setTheme(t); };
  return (
    <div style={{ display:'flex', gap:2, padding:3, borderRadius:'var(--radius-sm)', background:'var(--surface-2)', border:'1px solid var(--border)' }}>
      {['light','dark'].map(t => (
        <button key={t} onClick={() => apply(t)} title={t}
          style={{ display:'flex', alignItems:'center', justifyContent:'center', width:30, height:26, borderRadius:6, border:'none', cursor:'pointer',
            background: theme===t ? 'var(--surface)' : 'transparent', color: theme===t ? 'var(--accent)' : 'var(--ink-4)',
            boxShadow: theme===t ? 'var(--shadow-xs)' : 'none', transition:'all var(--dur) var(--ease)' }}>
          <Icon name={t==='light'?'sun':'moon'} size={15} />
        </button>
      ))}
    </div>
  );
}

/* ── Status dot ─────────────────────────────────────────────────────────── */
function Dot({ color = 'var(--ok)', pulse }) {
  return <span style={{ width:7, height:7, borderRadius:'50%', background:color, display:'inline-block',
    boxShadow:`0 0 0 0 ${color}`, animation: pulse ? 'sc-pulse 1.8s var(--ease) infinite' : 'none' }} />;
}

Object.assign(window, { Icon, Logo, Btn, Tag, Tier, ThemeToggle, Dot });
