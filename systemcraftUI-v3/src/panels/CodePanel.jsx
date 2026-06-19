import { useState, useRef, useCallback, useEffect, useMemo, useContext } from 'react'
import Editor from '@monaco-editor/react'
import { ChevronLeft, ChevronRight, Search, FolderOpen, SlidersHorizontal } from 'lucide-react'
import { C } from '../theme'
import { SessionCtx } from '../components/Session'
import { applyConfig, fetchCodefile } from '../lib/api'

// ── CSS var resolver (for Monaco/xterm — they need real hex, not var()) ──
function readVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

// ── Which theme name does the <html> currently represent? ──
function getCurrentThemeName() {
  const attr = document.documentElement.getAttribute('data-theme')
  const isDark = attr === 'dark' || (!attr && window.matchMedia('(prefers-color-scheme: dark)').matches)
  return isDark ? 'sc-dark' : 'sc-light'
}

// ── Build Monaco theme from resolved CSS tokens ──
function buildMonacoTheme(isDark) {
  const bg        = readVar('--bg')
  const surface   = readVar('--surface')
  const surface2  = readVar('--surface-2')
  const surface3  = readVar('--surface-3')
  const ink       = readVar('--ink')
  const ink2      = readVar('--ink-2')
  const ink3      = readVar('--ink-3')
  const ink4      = readVar('--ink-4')
  const accent    = readVar('--accent')
  const ok        = readVar('--ok')
  const warn      = readVar('--warn')

  // Monaco rules expect 6-char hex WITHOUT '#', colors map expects WITH '#'
  const hex = (c) => c.startsWith('#') ? c.slice(1) : c

  return {
    base: isDark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: hex(ink4), fontStyle: 'italic' },
      { token: 'keyword', foreground: hex(accent) },
      { token: 'string', foreground: hex(ok) },
      { token: 'number', foreground: hex(warn) },
      { token: 'type.identifier', foreground: hex(accent) },
    ],
    colors: {
      'editor.background':              bg,
      'editor.foreground':              ink,
      'editorLineNumber.foreground':      ink4,
      'editorLineNumber.activeForeground': ink2,
      'editor.selectionBackground':      surface3,
      'editor.lineHighlightBackground':   surface2,
      'editorCursor.foreground':         accent,
      'editorGutter.background':         bg,
      'editorWidget.background':         surface,
      'editorSuggestWidget.background':  surface,
      'editorSuggestWidget.border':      surface3,
      'input.background':                bg,
      'input.border':                    surface3,
    },
  }
}

// ── Inject editor CSS (uses CSS vars so auto-adapts to theme) ──
let cssInjected = false
function injectMonacoCss() {
  if (cssInjected) return
  cssInjected = true
  const style = document.createElement('style')
  style.textContent = `
    .todo-line-highlight { background: color-mix(in srgb, var(--warn) 7%, transparent) !important; border-left: 2px solid var(--warn) !important; }
    .todo-glyph {
      background: var(--warn);
      border-radius: 50%;
      width: 8px !important;
      height: 8px !important;
      margin-top: 7px !important;
      margin-left: 3px !important;
      cursor: pointer;
    }
  `
  document.head.appendChild(style)
}

const EDITOR_THEMES = [
  { value: 'sc-dark', label: 'SystemCraft Dark' },
  { value: 'vs-dark', label: 'VS Dark' },
  { value: 'vs', label: 'VS Light' },
  { value: 'hc-black', label: 'High Contrast' },
]

const EDITOR_TYPES = [
  { value: 'default', label: 'Default' },
  { value: 'vim', label: 'Vim', soon: true },
  { value: 'emacs', label: 'Emacs', soon: true },
]

const DEFAULT_SETTINGS = {
  theme: 'sc-dark',
  fontSize: 13,
  tabSize: 2,
  wordWrap: 'off',
  minimap: false,
  editorType: 'default',
}

function loadSettings() {
  try {
    const s = localStorage.getItem('sc_editor_settings')
    return s ? { ...DEFAULT_SETTINGS, ...JSON.parse(s) } : DEFAULT_SETTINGS
  } catch { return DEFAULT_SETTINGS }
}

function saveSettings(s) {
  try { localStorage.setItem('sc_editor_settings', JSON.stringify(s)) } catch {}
}

// ── Language detection from file extension ──────────────────────────
function getLanguage(path) {
  const ext = (path || '').split('.').pop()?.toLowerCase()
  const map = {
    py: 'python', js: 'javascript', ts: 'typescript', json: 'json',
    yaml: 'yaml', yml: 'yaml', toml: 'toml', conf: 'ini', ini: 'ini',
    cfg: 'ini', sql: 'sql', sh: 'shell', bash: 'shell', md: 'markdown',
    xml: 'xml', html: 'html', css: 'css', dockerfile: 'dockerfile',
    java: 'java', go: 'go', rs: 'rust', c: 'c', cpp: 'cpp', h: 'c',
    proto: 'protobuf', env: 'shell',
  }
  return map[ext] || 'text'
}

// ── Build file tree from manifest code_files ───────────────────────
function buildFileTree(codeFiles) {
  if (!codeFiles?.length) return []
  const tree = {}
  for (const f of codeFiles) {
    const parts = f.path.split('/')
    const dir = parts.slice(0, -1).join('/') || 'root'
    const name = parts[parts.length - 1]
    if (!tree[dir]) tree[dir] = []
    tree[dir].push({ name, path: f.path, hasTodo: f.hasTodo })
  }
  return Object.entries(tree).map(([dir, children]) => ({ name: dir, children }))
}

function getTodoLines(content) {
  if (!content) return []
  return content.split('\n').reduce((acc, line, i) => {
    if (line.includes('# TODO:') || line.includes('// TODO:') || line.includes('-- TODO:')) acc.push(i + 1)
    return acc
  }, [])
}

function FileTree({ tree, activeFile, onSelect, applied }) {
  const [expanded, setExpanded] = useState(() => {
    const initial = {}
    if (tree) tree.forEach(dir => { initial[dir.name] = true })
    return initial
  })

  useEffect(() => {
    setExpanded(prev => {
      const next = { ...prev }
      tree.forEach(dir => { if (!(dir.name in next)) next[dir.name] = true })
      return next
    })
  }, [tree])

  if (!tree.length) return <div className="font-mono text-[0.625rem] text-ink4 px-3 py-2">no files</div>

  return (
    <div className="py-1">
      {tree.map(dir => (
        <div key={dir.name}>
          <div
            onClick={() => setExpanded(e => ({ ...e, [dir.name]: !e[dir.name] }))}
            className="flex items-center gap-1.5 px-3 py-1 cursor-pointer hover:bg-bg3 transition-colors"
          >
            <div
              className="text-[0.5rem] text-ink4 leading-none transition-transform"
              style={{ transform: expanded[dir.name] ? 'rotate(90deg)' : 'none' }}
            >▶</div>
            <FolderOpen size={12} className="text-warn/70" />
            <div className="font-mono text-[0.6875rem] text-ink3">{dir.name}</div>
          </div>
          {expanded[dir.name] && dir.children.map(file => (
            <div
              key={file.path}
              onClick={() => onSelect(file.path)}
              className="flex items-center gap-1.5 pl-7 pr-3 py-1 cursor-pointer transition-colors"
              style={{
                backgroundColor: activeFile === file.path ? C.accentSoft : 'transparent',
                borderRight: activeFile === file.path ? `2px solid ${C.accent}` : '2px solid transparent',
              }}
              onMouseEnter={e => {
                if (activeFile !== file.path) e.currentTarget.style.backgroundColor = C.bg3
              }}
              onMouseLeave={e => {
                if (activeFile !== file.path) e.currentTarget.style.backgroundColor = 'transparent'
              }}
            >
              <div
                className="font-mono text-[0.6875rem] flex-1"
                style={{ color: activeFile === file.path ? C.ink1 : C.ink3 }}
              >
                {file.name}
              </div>
              {file.hasTodo && !applied && (
                <div
                  className="font-mono text-[0.5rem] rounded-[4px] px-1 leading-[1.6]"
                  style={{
                    color: C.warn,
                    backgroundColor: C.warnSoft,
                    border: `1px solid color-mix(in srgb, ${C.warn} 20%, transparent)`,
                  }}
                >
                  TODO
                </div>
              )}
              {file.hasTodo && applied && (
                <div className="text-[0.5625rem] text-ok">✓</div>
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

export default function CodePanel({ onApply, onContextChange, onAiOpen }) {
  const { sessionId, appReady, manifest, lastComponentAdded, onClearLastComponentAdded, currentState } = useContext(SessionCtx)
  const [activeFile, setActiveFile] = useState('')
  const [componentBanner, setComponentBanner] = useState(null)
  const [applied, setApplied] = useState(false)
  const [explorerOpen, setExplorerOpen] = useState(true)
  const [fileContents, setFileContents] = useState({})
  const [fileLoading, setFileLoading] = useState({})
  const [todoLines, setTodoLines] = useState({})
  const [todoIndex, setTodoIndex] = useState(0)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settings, setSettings] = useState(loadSettings)
  const [reloadState, setReloadState] = useState(null)
  const [reloading, setReloading] = useState(false)
  // Transient "✓ pushed · reloading" confirmation — clears after a few seconds
  // so the Apply button re-enables and the user can apply again if needed.
  const [justPushed, setJustPushed] = useState(false)
  const justPushedTimer = useRef(null)
  const fileTreeInitRef = useRef(false)

  const editorRef = useRef(null)
  const monacoRef = useRef(null)
  const monacoInstanceRef = useRef(null)
  const decorationsRef = useRef(null)
  const tabsScrollRef = useRef(null)
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const [openTabs, setOpenTabs] = useState([])

  // Build dynamic file tree from manifest
  const fileTree = useMemo(() => buildFileTree(manifest?.code_files), [manifest?.code_files])
  const codeFilePaths = useMemo(() => new Set((manifest?.code_files || []).map(f => f.path)), [manifest?.code_files])

  // Default-open the first file with hasTodo, else first file
  useEffect(() => {
    if (!manifest?.code_files?.length || fileTreeInitRef.current) return
    const codeFiles = manifest.code_files
    const firstTodo = codeFiles.find(f => f.hasTodo)
    const first = firstTodo || codeFiles[0]
    if (first) {
      fileTreeInitRef.current = true
      setActiveFile(first.path)
      setOpenTabs([first.path])
    }
  }, [manifest?.code_files])

  // Reset applied flag when currentState (tier) changes, so TODO highlights reappear
  useEffect(() => {
    setApplied(false)
    setFileContents({})
    setTodoLines({})
    setTodoIndex(0)
    setReloadState(null)
    fileTreeInitRef.current = false
  }, [currentState])

  // Fetch file content when activeFile changes and we haven't loaded it yet
  useEffect(() => {
    if (!activeFile || !sessionId || fileContents[activeFile] !== undefined) return
    setFileLoading(prev => ({ ...prev, [activeFile]: true }))
    fetchCodefile(sessionId, activeFile)
      .then(data => {
        setFileContents(prev => ({ ...prev, [activeFile]: data.content || '' }))
      })
      .catch((err) => {
        console.warn('fetchCodefile failed', activeFile, err)
        setFileContents(prev => ({ ...prev, [activeFile]: `// Failed to load file: ${err?.message ?? err}` }))
      })
      .finally(() => {
        setFileLoading(prev => ({ ...prev, [activeFile]: false }))
      })
  }, [activeFile, sessionId])

  const language = getLanguage(activeFile)

  const openTab = useCallback((path) => {
    setOpenTabs(prev => prev.includes(path) ? prev : [...prev, path])
    setActiveFile(path)
    setTodoIndex(0)
  }, [])

  const closeTab = useCallback((path, e) => {
    e.stopPropagation()
    setOpenTabs(prev => {
      const next = prev.filter(p => p !== path)
      if (activeFile === path && next.length > 0) setActiveFile(next[next.length - 1])
      return next
    })
  }, [activeFile])

  const applyDecorations = useCallback(() => {
    const editor = editorRef.current
    const monaco = monacoRef.current
    if (!editor || !monaco) return

    const content = fileContents[activeFile] || ''
    const lines = getTodoLines(content)
    setTodoLines(prev => ({ ...prev, [activeFile]: lines }))

    if (decorationsRef.current) decorationsRef.current.clear()

    if (lines.length > 0 && !applied) {
      decorationsRef.current = editor.createDecorationsCollection(
        lines.map(ln => ({
          range: new monaco.Range(ln, 1, ln + 3, 1),
          options: {
            isWholeLine: true,
            className: 'todo-line-highlight',
            glyphMarginClassName: 'todo-glyph',
            glyphMarginHoverMessage: { value: '**TODO** — this is the line to fix' },
          },
        }))
      )
    }
  }, [activeFile, fileContents, applied])

  const allTodos = useMemo(() => {
    return Object.entries(todoLines).flatMap(([f, lines]) =>
      lines.map(line => ({ file: f, line }))
    ).sort((a, b) => {
      const order = (manifest?.code_files || []).map(cf => cf.path)
      return order.indexOf(a.file) - order.indexOf(b.file) || a.line - b.line
    }).map((t, idx) => ({ ...t, globalIdx: idx }))
  }, [todoLines, manifest?.code_files])

  const jumpToTodo = useCallback((direction = 'next') => {
    const editor = editorRef.current
    if (!editor || allTodos.length === 0) return

    let idx = todoIndex
    if (direction === 'next') idx = (todoIndex + 1) % allTodos.length
    else if (direction === 'prev') idx = (todoIndex - 1 + allTodos.length) % allTodos.length

    const todo = allTodos[idx]
    setTodoIndex(idx)
    setActiveFile(todo.file)
    setTimeout(() => {
      if (editorRef.current) {
        editorRef.current.revealLineInCenter(todo.line)
        editorRef.current.setPosition({ lineNumber: todo.line, column: 1 })
        editorRef.current.focus()
      }
    }, 0)
  }, [allTodos, todoIndex])

  const openSearch = useCallback(() => {
    editorRef.current?.getAction('actions.find')?.run()
  }, [])

  const updateSetting = useCallback((key, value) => {
    setSettings(prev => {
      const next = { ...prev, [key]: value }
      saveSettings(next)
      return next
    })
  }, [])

  // Report active file context to Session-level AI panel
  useEffect(() => {
    if (onContextChange && activeFile) {
      onContextChange({
        path: activeFile,
        content: fileContents[activeFile] || '',
        language,
      })
    }
  }, [activeFile, onContextChange, fileContents, language])

  // Clear reload error when switching files
  useEffect(() => { setReloadState(null) }, [activeFile])

  // Auto-navigate when a component is added
  useEffect(() => {
    if (!lastComponentAdded) return
    const { component, opens_file } = lastComponentAdded
    if (opens_file && codeFilePaths.has(opens_file)) {
      openTab(opens_file)
      setComponentBanner({ component, opens_file })
    }
    if (onClearLastComponentAdded) onClearLastComponentAdded()
  }, [lastComponentAdded])

  function defineBothThemes(monaco) {
    monaco.editor.defineTheme('sc-dark', buildMonacoTheme(true))
    monaco.editor.defineTheme('sc-light', buildMonacoTheme(false))
  }

  function applyCurrentTheme(monaco) {
    monaco.editor.setTheme(getCurrentThemeName())
  }

  function handleEditorWillMount(monaco) {
    injectMonacoCss()
    defineBothThemes(monaco)
    applyCurrentTheme(monaco)
    monacoInstanceRef.current = monaco
  }

  function handleEditorDidMount(editor, monaco) {
    editorRef.current = editor
    monacoRef.current = monaco
    if (!monacoInstanceRef.current) monacoInstanceRef.current = monaco
    applyDecorations()
    setTimeout(() => jumpToTodo('current'), 100)
  }

  useEffect(() => {
    applyDecorations()
  }, [activeFile, applied, applyDecorations])

  // Flash the "✓ pushed · reloading" confirmation, then re-enable Apply.
  const flashPushed = useCallback(() => {
    setJustPushed(true)
    if (justPushedTimer.current) clearTimeout(justPushedTimer.current)
    justPushedTimer.current = setTimeout(() => setJustPushed(false), 4000)
  }, [])

  useEffect(() => () => { if (justPushedTimer.current) clearTimeout(justPushedTimer.current) }, [])

  async function handleApply() {
    if (!appReady) return
    const content = fileContents[activeFile] || ''
    if (!sessionId) {
      setApplied(true)
      setTodoIndex(0)
      flashPushed()
      if (decorationsRef.current) decorationsRef.current.clear()
      if (onApply) onApply()
      return
    }
    setReloading(true)
    setReloadState(null)
    try {
      const result = await applyConfig(sessionId, activeFile, content)
      if (result.ok) {
        setApplied(true)
        setTodoIndex(0)
        flashPushed()
        if (decorationsRef.current) decorationsRef.current.clear()
        if (onApply) onApply()
      } else {
        setReloadState({ status: result.status, error: result.error, log_tail: result.log_tail })
      }
    } catch (err) {
      setReloadState({ status: 'fatal', error: 'network error reaching backend', log_tail: null })
    } finally {
      setReloading(false)
    }
  }

  /** Observe <html data-theme> changes — re-define + re-apply Monaco themes */
  useEffect(() => {
    const observer = new MutationObserver(() => {
      const monaco = monacoInstanceRef.current
      if (!monaco) return
      defineBothThemes(monaco)
      // Only override if user is on one of our custom themes
      const st = settingsRef.current.theme
      if (st === 'sc-dark' || st === 'sc-light') {
        applyCurrentTheme(monaco)
      }
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  const totalTodos = allTodos.length
  const hasTodo = totalTodos > 0 && !applied
  const isLoading = fileLoading[activeFile]
  const hasContent = activeFile && fileContents[activeFile] !== undefined

  const scrollTabs = (dir) => {
    if (tabsScrollRef.current) tabsScrollRef.current.scrollLeft += dir * 120
  }

  // Resolve which service/dir the active file belongs to (for apply bar label)
  const applyService = activeFile ? activeFile.split('/')[0] : 'app'

  return (
    <div className="h-full flex bg-bg1 overflow-hidden">
      {/* File Explorer */}
      {explorerOpen && (
        <div className="w-[160px] shrink-0 bg-bg0 border-r border-line1 flex flex-col overflow-hidden">
          <div className="px-3 py-1.5 border-b border-line1 flex items-center gap-1.5">
            <div className="font-mono text-[0.5625rem] text-ink4 tracking-[0.06em] uppercase flex-1">Explorer</div>
          </div>
          <div className="flex-1 overflow-y-auto">
            <FileTree tree={fileTree} activeFile={activeFile} onSelect={openTab} applied={applied} />
          </div>
        </div>
      )}

      {/* Editor area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">

        {/* Toolbar */}
        <div className="h-[34px] shrink-0 flex items-center bg-bg0 border-b border-line1 px-1 gap-1">
          <button
            onClick={() => setExplorerOpen(e => !e)}
            className="p-1 rounded transition-colors hover:text-ink2"
            style={{ color: explorerOpen ? C.accent : C.ink4 }}
            title="Toggle file explorer"
          >
            <FolderOpen size={14} />
          </button>
          <button
            onClick={openSearch}
            className="p-1 rounded text-ink4 hover:text-ink2 transition-colors"
            title="Search in file (Ctrl+F)"
          >
            <Search size={14} />
          </button>
          <button
            onClick={() => setSettingsOpen(true)}
            className="p-1 rounded text-ink4 hover:text-ink2 transition-colors"
            title="Editor settings"
          >
            <SlidersHorizontal size={14} />
          </button>
          {hasTodo && (
            <div className="flex items-center gap-1">
              <button
                onClick={() => jumpToTodo('prev')}
                className="font-mono text-[0.5625rem] rounded px-1.5 py-1 cursor-pointer flex items-center transition-colors"
                style={{
                  color: C.warn,
                  backgroundColor: C.warnSoft,
                  border: `1px solid color-mix(in srgb, ${C.warn} 27%, transparent)`,
                }}
                onMouseEnter={e => e.currentTarget.style.backgroundColor = 'color-mix(in srgb, var(--warn) 18%, transparent)'}
                onMouseLeave={e => e.currentTarget.style.backgroundColor = C.warnSoft}
                title="Previous TODO"
              >
                ← Prev
              </button>
              <div
                className="font-mono text-[0.5625rem] rounded px-1.5 py-1"
                style={{
                  color: C.warn,
                  backgroundColor: C.warnSoft,
                  border: `1px solid color-mix(in srgb, ${C.warn} 27%, transparent)`,
                }}
              >
                {totalTodos > 0 ? todoIndex + 1 : 0}/{totalTodos}
              </div>
              <button
                onClick={() => jumpToTodo('next')}
                className="font-mono text-[0.5625rem] rounded px-1.5 py-1 cursor-pointer flex items-center transition-colors"
                style={{
                  color: C.warn,
                  backgroundColor: C.warnSoft,
                  border: `1px solid color-mix(in srgb, ${C.warn} 27%, transparent)`,
                }}
                onMouseEnter={e => e.currentTarget.style.backgroundColor = 'color-mix(in srgb, var(--warn) 18%, transparent)'}
                onMouseLeave={e => e.currentTarget.style.backgroundColor = C.warnSoft}
                title="Next TODO"
              >
                Next →
              </button>
            </div>
          )}
          {applied && (
            <div className="font-mono text-[0.5625rem] text-ok flex items-center gap-1">
              ✓ fix applied
            </div>
          )}

          {/* Tab scroll + tabs */}
          <div className="flex-1 flex items-center overflow-hidden ml-1">
            <button onClick={() => scrollTabs(-1)} className="text-ink4 p-0.5 shrink-0" title="Scroll left">
              <ChevronLeft size={14} />
            </button>
            <div ref={tabsScrollRef} className="flex overflow-hidden flex-1" style={{ scrollBehavior: 'smooth' }}>
              {openTabs.map(path => {
                const fname = path.split('/').pop()
                const hasFTodo = getTodoLines(fileContents[path] || '').length > 0 && !applied
                return (
                  <div
                    key={path}
                    onClick={() => setActiveFile(path)}
                    className="flex items-center gap-1.5 px-3 h-[34px] border-r border-line1 cursor-pointer relative whitespace-nowrap shrink-0 transition-colors"
                    style={{
                      backgroundColor: activeFile === path ? C.bg1 : 'transparent',
                      color: activeFile === path ? C.ink1 : C.ink3,
                    }}
                    onMouseEnter={e => {
                      if (activeFile !== path) e.currentTarget.style.color = C.ink2
                    }}
                    onMouseLeave={e => {
                      if (activeFile !== path) e.currentTarget.style.color = C.ink3
                    }}
                  >
                    <div className="font-mono text-[0.625rem]">{fname}</div>
                    {hasFTodo && <div className="w-[5px] h-[5px] rounded-full bg-warn shrink-0" />}
                    <span
                      onClick={(e) => closeTab(path, e)}
                      className="text-xs text-ink4 leading-none px-0.5 hover:text-crit transition-colors ml-0.5"
                    >
                      ×
                    </span>
                    {activeFile === path && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-warn" />}
                  </div>
                )
              })}
            </div>
            <button onClick={() => scrollTabs(1)} className="text-ink4 p-0.5 shrink-0" title="Scroll right">
              <ChevronRight size={14} />
            </button>
          </div>
        </div>

        {/* Breadcrumb */}
        <div className="px-4 py-1 bg-bg1 border-b border-line1 shrink-0 flex items-center justify-between">
          <div className="font-mono text-[0.5625rem] text-ink4">
            {activeFile ? activeFile.split('/').join(' › ') : 'no file open'}
          </div>
          <div className="font-mono text-[0.5625rem] text-ink4">
            {language}
          </div>
        </div>

        {/* Component-added banner */}
        {componentBanner && (
          <div
            className="px-4 py-1.5 shrink-0 flex items-center justify-between border-b"
            style={{
              backgroundColor: `color-mix(in srgb, ${C.ok} 7%, transparent)`,
              borderBottom: `1px solid color-mix(in srgb, ${C.ok} 20%, transparent)`,
              borderLeft: `3px solid ${C.ok}`,
            }}
          >
            <div className="flex items-center gap-2">
              <div className="w-1.5 h-1.5 rounded-full bg-ok shrink-0" />
              <div className="font-mono text-[0.625rem] text-ok font-bold">
                {componentBanner.component.charAt(0).toUpperCase() + componentBanner.component.slice(1)} is now active
              </div>
              <div className="font-mono text-[0.5625rem] text-ink3">
                — this is the code running it
              </div>
            </div>
            <button
              onClick={() => setComponentBanner(null)}
              className="font-mono text-xs text-ink4 bg-transparent border-0 cursor-pointer leading-none px-1 hover:text-ink2 transition-colors"
            >
              ×
            </button>
          </div>
        )}

        {/* Editor + AI panel row */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Monaco */}
          <div className="flex-1 min-w-0 overflow-hidden">
            {isLoading && (
              <div className="flex items-center justify-center h-full">
                <div className="font-mono text-[0.6875rem] text-ink3">loading…</div>
              </div>
            )}
            {!isLoading && hasContent && (
              <Editor
                height="100%"
                language={language}
                value={fileContents[activeFile]}
                theme={settings.theme}
                beforeMount={handleEditorWillMount}
                onMount={handleEditorDidMount}
                onChange={val => {
                  setFileContents(prev => ({ ...prev, [activeFile]: val || '' }))
                  setReloadState(null)
                  setJustPushed(false)
                }}
                options={{
                  fontSize: settings.fontSize,
                  fontFamily: '"JetBrains Mono", monospace',
                  tabSize: settings.tabSize,
                  lineNumbers: 'on',
                  glyphMargin: true,
                  minimap: { enabled: settings.minimap },
                  scrollBeyondLastLine: false,
                  wordWrap: settings.wordWrap,
                  folding: true,
                  renderLineHighlight: 'line',
                  lineDecorationsWidth: 2,
                  lineNumbersMinChars: 3,
                  padding: { top: 8, bottom: 8 },
                  smoothScrolling: true,
                  cursorBlinking: 'smooth',
                  bracketPairColorization: { enabled: true },
                  find: { autoFindInSelection: 'multiline' },
                }}
              />
            )}
            {!isLoading && !hasContent && activeFile && (
              <div className="flex items-center justify-center h-full">
                <div className="font-mono text-[0.6875rem] text-ink3">select a file to edit</div>
              </div>
            )}
            {!activeFile && (
              <div className="flex items-center justify-center h-full">
                <div className="font-mono text-[0.6875rem] text-ink3">select a file to edit</div>
              </div>
            )}
          </div>
        </div>

        {/* Apply bar */}
        {activeFile && (
          <div
            className="px-4 border-t border-line1 shrink-0 transition-colors duration-300"
            style={{
              backgroundColor: justPushed ? C.okSoft : (reloadState ? C.critSoft : C.bg1),
              paddingTop: reloadState ? '0.75rem' : '0.875rem',
              paddingBottom: reloadState ? '0.75rem' : '0.875rem',
            }}
          >
            {/* Error details box */}
            {reloadState && (
              <div className="mb-3">
                <div className="flex items-center justify-between mb-2">
                  <div className="font-mono text-[0.5625rem] text-crit flex items-center gap-1">
                    ✗ Reload failed
                  </div>
                  <button
                    onClick={() => setReloadState(null)}
                    className="font-mono text-xs text-ink4 hover:text-ink2 bg-transparent border-0 cursor-pointer leading-none px-1 transition-colors"
                  >
                    ×
                  </button>
                </div>

                {reloadState.status === 'compile_error' && (
                  <div>
                    <div className="font-mono text-[0.5625rem] text-crit mb-1">Compile error</div>
                    <pre
                      className="font-mono text-[0.625rem] text-ink2 bg-bg0 p-2 rounded overflow-auto max-h-[160px] whitespace-pre-wrap"
                      style={{ border: `1px solid color-mix(in srgb, ${C.crit} 15%, transparent)` }}
                    >{reloadState.error}</pre>
                  </div>
                )}
                {reloadState.status === 'fatal' && (
                  <div>
                    <div className="font-mono text-[0.5625rem] text-crit mb-1">App crashed on reload</div>
                    <pre
                      className="font-mono text-[0.625rem] text-ink2 bg-bg0 p-2 rounded overflow-auto max-h-[160px] whitespace-pre-wrap"
                      style={{ border: `1px solid color-mix(in srgb, ${C.crit} 15%, transparent)` }}
                    >{reloadState.log_tail || reloadState.error}</pre>
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-3">
              {justPushed && !reloadState && (
                <div className="font-mono text-[0.5625rem] text-ok flex items-center gap-1">
                  ✓ pushed to {applyService} · reloading
                </div>
              )}
              <button
                onClick={handleApply}
                disabled={reloading || justPushed || !appReady}
                className="font-mono text-xs font-semibold rounded px-4 py-1.5 shrink-0 transition-opacity disabled:cursor-default disabled:opacity-35"
                style={{
                  color: justPushed ? C.ok : C.bg0,
                  backgroundColor: justPushed ? 'transparent' : (reloadState ? C.crit : C.accent),
                  border: justPushed
                    ? `1px solid color-mix(in srgb, ${C.ok} 33%, transparent)`
                    : (reloadState
                      ? `1px solid ${C.crit}`
                      : `1px solid ${C.accent}`),
                  cursor: (reloading || justPushed || !appReady) ? 'default' : 'pointer',
                }}
                onMouseEnter={e => {
                  if (!reloading && !justPushed && appReady) e.currentTarget.style.opacity = '0.88'
                }}
                onMouseLeave={e => {
                  if (!reloading && !justPushed && appReady) e.currentTarget.style.opacity = '1'
                }}
              >
                {reloading ? '… reloading' : (justPushed ? '✓ Applied' : (reloadState ? '✗ Retry' : `▶ Reload ${applyService}`))}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Editor settings modal */}
      {settingsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center" onClick={() => setSettingsOpen(false)}>
          <div className="fixed inset-0 bg-black/50" />
          <div
            className="relative bg-bg1 border border-line1 rounded-lg p-5 w-[90%] max-w-[420px]"
            style={{ boxShadow: '0 20px 60px rgba(0,0,0,0.3)' }}
            onClick={e => e.stopPropagation()}
          >
            <div className="font-mono text-[0.6875rem] text-ink4 mb-4 tracking-[0.06em] uppercase">
              Editor Settings
            </div>

            {/* Theme */}
            <div className="mb-4">
              <div className="font-mono text-[0.625rem] text-ink4 mb-1.5 uppercase tracking-[0.05em]">Theme</div>
              <div className="flex gap-1.5 flex-wrap">
                {EDITOR_THEMES.map(t => (
                  <button
                    key={t.value}
                    onClick={() => updateSetting('theme', t.value)}
                    className="font-mono text-[0.6875rem] px-[1.25rem] py-1.5 rounded cursor-pointer transition-all"
                    style={{
                      border: `1px solid ${settings.theme === t.value ? C.accent : C.line2}`,
                      backgroundColor: settings.theme === t.value ? C.accentSoft : 'transparent',
                      color: settings.theme === t.value ? C.accent : C.ink3,
                    }}
                    onMouseEnter={e => {
                      e.currentTarget.style.borderColor = C.accentLine
                      e.currentTarget.style.color = C.ink2
                    }}
                    onMouseLeave={e => {
                      e.currentTarget.style.borderColor = settings.theme === t.value ? C.accent : C.line2
                      e.currentTarget.style.color = settings.theme === t.value ? C.accent : C.ink3
                    }}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Editor type */}
            <div className="mb-4">
              <div className="font-mono text-[0.625rem] text-ink4 mb-1.5 uppercase tracking-[0.05em]">Keybindings</div>
              <div className="flex gap-1.5">
                {EDITOR_TYPES.map(t => (
                  <button
                    key={t.value}
                    onClick={() => !t.soon && updateSetting('editorType', t.value)}
                    className="font-mono text-[0.6875rem] px-[1.25rem] py-1.5 rounded transition-all flex items-center gap-1"
                    style={{
                      cursor: t.soon ? 'not-allowed' : 'pointer',
                      border: `1px solid ${settings.editorType === t.value && !t.soon ? C.accent : C.line2}`,
                      backgroundColor: settings.editorType === t.value && !t.soon ? C.accentSoft : 'transparent',
                      color: t.soon ? C.ink4 : (settings.editorType === t.value ? C.accent : C.ink3),
                      opacity: t.soon ? 0.5 : 1,
                    }}
                    title={t.soon ? 'Requires monaco-vim / monaco-emacs package' : ''}
                  >
                    {t.label}
                    {t.soon && <span className="text-[0.5rem] text-ink4">soon</span>}
                  </button>
                ))}
              </div>
            </div>

            {/* Font size */}
            <div className="mb-4">
              <div className="font-mono text-[0.625rem] text-ink4 mb-1.5 uppercase tracking-[0.05em]">
                Font Size — {settings.fontSize}px
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {[10, 11, 12, 13, 14, 15, 16, 18, 20].map(sz => (
                  <button
                    key={sz}
                    onClick={() => updateSetting('fontSize', sz)}
                    className="font-mono text-[0.625rem] w-[30px] h-[26px] rounded cursor-pointer transition-all"
                    style={{
                      border: `1px solid ${settings.fontSize === sz ? C.accent : C.line2}`,
                      backgroundColor: settings.fontSize === sz ? C.accentSoft : 'transparent',
                      color: settings.fontSize === sz ? C.accent : C.ink3,
                    }}
                    onMouseEnter={e => {
                      e.currentTarget.style.borderColor = C.accentLine
                      e.currentTarget.style.color = C.ink2
                    }}
                    onMouseLeave={e => {
                      e.currentTarget.style.borderColor = settings.fontSize === sz ? C.accent : C.line2
                      e.currentTarget.style.color = settings.fontSize === sz ? C.accent : C.ink3
                    }}
                  >
                    {sz}
                  </button>
                ))}
              </div>
            </div>

            {/* Tab size */}
            <div className="mb-4">
              <div className="font-mono text-[0.625rem] text-ink4 mb-1.5 uppercase tracking-[0.05em]">Tab Size</div>
              <div className="flex gap-1.5">
                {[2, 4].map(ts => (
                  <button
                    key={ts}
                    onClick={() => updateSetting('tabSize', ts)}
                    className="font-mono text-[0.6875rem] px-3 py-1.5 rounded cursor-pointer transition-all"
                    style={{
                      border: `1px solid ${settings.tabSize === ts ? C.accent : C.line2}`,
                      backgroundColor: settings.tabSize === ts ? C.accentSoft : 'transparent',
                      color: settings.tabSize === ts ? C.accent : C.ink3,
                    }}
                    onMouseEnter={e => {
                      e.currentTarget.style.borderColor = C.accentLine
                      e.currentTarget.style.color = C.ink2
                    }}
                    onMouseLeave={e => {
                      e.currentTarget.style.borderColor = settings.tabSize === ts ? C.accent : C.line2
                      e.currentTarget.style.color = settings.tabSize === ts ? C.accent : C.ink3
                    }}
                  >
                    {ts} spaces
                  </button>
                ))}
              </div>
            </div>

            {/* Toggles */}
            <div className="flex flex-col gap-1 mb-4">
              {[
                { key: 'wordWrap', label: 'Word wrap', on: 'on', off: 'off', current: settings.wordWrap === 'on' },
                { key: 'minimap', label: 'Minimap', on: true, off: false, current: settings.minimap },
              ].map(({ key, label, on, off, current }) => (
                <div key={key} className="flex items-center justify-between py-1">
                  <div className="font-mono text-xs text-ink2">{label}</div>
                  <button
                    onClick={() => updateSetting(key, current ? off : on)}
                    className="w-10 h-[22px] rounded-[11px] cursor-pointer border-0 relative transition-colors"
                    style={{ backgroundColor: current ? C.accent : C.line2 }}
                  >
                    <div
                      className="absolute top-[3px] w-4 h-4 rounded-full bg-white transition-all"
                      style={{ left: current ? '21px' : '3px' }}
                    />
                  </button>
                </div>
              ))}
            </div>

            {/* Reset + Done */}
            <div className="flex gap-2">
              <button
                onClick={() => { setSettings(DEFAULT_SETTINGS); saveSettings(DEFAULT_SETTINGS) }}
                className="font-mono text-xs text-ink3 bg-transparent border border-line2 rounded px-3 py-1.5 cursor-pointer flex-1 hover:border-line3 hover:text-ink2 transition-colors"
              >
                Reset defaults
              </button>
              <button
                onClick={() => setSettingsOpen(false)}
                className="font-mono text-xs font-semibold text-bg0 bg-accent border-0 rounded px-4 py-1.5 cursor-pointer flex-1 hover:opacity-[0.88] transition-opacity"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
