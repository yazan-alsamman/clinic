import { useEffect, useRef } from 'react'

/**
 * تحديث دوري خفيف:
 * - لا يرسل طلباً جديداً قبل انتهاء السابق (كانت الطلبات تتراكم عندما يكون الخادم بطيئاً → تعليق).
 * - يتوقف عندما يكون التبويب مخفياً، ويحدّث فوراً عند العودة إليه.
 */
export function usePolling(fn: () => Promise<unknown> | void, intervalMs: number, enabled = true) {
  const fnRef = useRef(fn)
  fnRef.current = fn

  useEffect(() => {
    if (!enabled) return
    let inFlight = false
    const tick = async () => {
      if (inFlight || document.visibilityState === 'hidden') return
      inFlight = true
      try {
        await fnRef.current()
      } catch {
        /* الصفحة تعرض أخطاءها بنفسها */
      } finally {
        inFlight = false
      }
    }
    const id = window.setInterval(() => void tick(), intervalMs)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void tick()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [intervalMs, enabled])
}
