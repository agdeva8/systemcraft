import { useState, useRef, useEffect, useCallback } from 'react'
import { GripVertical, X, PanelLeft } from 'lucide-react'
import { C } from '../theme'

const MIN_W = 300
const MIN_H = 250

export default function FloatingWrapper({ title, color = C.ink1, defaultX, defaultY, defaultW = 420, defaultH = 400, onClose, onDock, children }) {
  const [pos, setPos] = useState({
    x: defaultX ?? window.innerWidth - defaultW - 24,
    y: defaultY ?? window.innerHeight - defaultH - 24,
  })
  const [size, setSize] = useState({ w: defaultW, h: defaultH })
  const dragging = useRef(false)
  const resizing = useRef(false)
  const dragOffset = useRef({ x: 0, y: 0 })
  const resizeStart = useRef({ x: 0, y: 0, w: 0, h: 0 })

  const onDragStart = useCallback((e) => {
    dragging.current = true
    dragOffset.current = { x: e.clientX - pos.x, y: e.clientY - pos.y }
    document.body.style.cursor = 'grabbing'
    document.body.style.userSelect = 'none'
  }, [pos])

  const onResizeStart = useCallback((e) => {
    e.stopPropagation()
    resizing.current = true
    resizeStart.current = { x: e.clientX, y: e.clientY, w: size.w, h: size.h }
    document.body.style.cursor = 'se-resize'
    document.body.style.userSelect = 'none'
  }, [size])

  useEffect(() => {
    const onMove = (e) => {
      if (dragging.current) {
        setPos({
          x: Math.max(0, Math.min(window.innerWidth - 100, e.clientX - dragOffset.current.x)),
          y: Math.max(0, Math.min(window.innerHeight - 50, e.clientY - dragOffset.current.y)),
        })
      }
      if (resizing.current) {
        setSize({
          w: Math.max(MIN_W, resizeStart.current.w + (e.clientX - resizeStart.current.x)),
          h: Math.max(MIN_H, resizeStart.current.h + (e.clientY - resizeStart.current.y)),
        })
      }
    }
    const onUp = () => {
      dragging.current = false
      resizing.current = false
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [])

  return (
    <div
      className="fixed z-[1000] flex flex-col overflow-hidden"
      style={{
        left: pos.x,
        top: pos.y,
        width: size.w,
        height: size.h,
        background: 'var(--surface)',
        border: `1px solid var(--border)`,
        borderRadius: 'var(--radius-lg)',
        boxShadow: 'var(--shadow-lg)',
      }}
    >
      {/* Header */}
      <div
        onMouseDown={onDragStart}
        className="h-[36px] shrink-0 flex items-center border-b border-line1 bg-bg1 cursor-grab px-2 gap-1.5"
      >
        <GripVertical size={16} className="text-ink4" />
        <div
          className="font-mono text-[0.8125rem] font-semibold flex-1 tracking-[0.02em]"
          style={{ color }}
        >
          {title}
        </div>
        {onDock && (
          <button
            onClick={onDock}
            title="Dock back"
            className="p-1 text-ink4 hover:text-accent bg-transparent border-none cursor-pointer flex items-center justify-center"
          >
            <PanelLeft size={16} />
          </button>
        )}
        <button
          onClick={onClose}
          title="Close"
          className="p-1 text-ink4 hover:text-ink1 bg-transparent border-none cursor-pointer flex items-center justify-center"
        >
          <X size={16} />
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {children}
      </div>

      {/* Resize handle */}
      <div
        onMouseDown={onResizeStart}
        className="absolute bottom-0 right-0 w-[18px] h-[18px] group"
        style={{ cursor: 'se-resize' }}
      >
        <div
          className="absolute right-1 bottom-1 w-2 h-2 border-r-2 border-b-2 border-line3 rounded-br-sm transition-colors group-hover:border-accent"
          style={{ borderRadius: '0 0 2px 0' }}
        />
      </div>
    </div>
  )
}
