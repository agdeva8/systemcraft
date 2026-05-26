import { useState, useEffect, useRef } from 'react'
import { createHeartbeatWs } from '../lib/api'

export function useSessionLifecycle(sessionId) {
  const [isConnected, setIsConnected] = useState(false)
  const heartbeatRef = useRef(null)

  useEffect(() => {
    if (!sessionId) return

    const hb = createHeartbeatWs(sessionId)
    heartbeatRef.current = hb

    const checkConnection = setInterval(() => {
      const ws = hb.getWs()
      setIsConnected(ws && ws.readyState === WebSocket.OPEN)
    }, 3000)

    return () => {
      clearInterval(checkConnection)
      if (heartbeatRef.current) heartbeatRef.current.cleanup()
    }
  }, [sessionId])

  return { isConnected }
}
