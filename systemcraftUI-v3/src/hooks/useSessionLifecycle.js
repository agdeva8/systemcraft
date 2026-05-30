import { useState, useEffect, useRef } from 'react'
import { createHeartbeatWs } from '../lib/api'

export function useSessionLifecycle(sessionId) {
  const [isConnected, setIsConnected] = useState(false)
  const heartbeatRef = useRef(null)

  useEffect(() => {
    if (!sessionId) {
      setIsConnected(false)
      return
    }

    const hb = createHeartbeatWs(sessionId, {
      onOpen: () => setIsConnected(true),
      onClose: () => setIsConnected(false),
    })
    heartbeatRef.current = hb

    const checkConnection = () => {
      const ws = hb.getWs()
      setIsConnected(Boolean(ws && ws.readyState === WebSocket.OPEN))
    }
    checkConnection()
    const interval = setInterval(checkConnection, 1000)

    return () => {
      clearInterval(interval)
      if (heartbeatRef.current) heartbeatRef.current.cleanup()
    }
  }, [sessionId])

  return { isConnected }
}
