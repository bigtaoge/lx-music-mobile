import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { Animated, StyleSheet, View } from 'react-native'
import Text from './Text'

type ToastPosition = 'top' | 'center' | 'bottom'
type ToastDuration = 'long' | 'short'

interface ToastInfo {
  message: string
  duration: ToastDuration
  position: ToastPosition
}

const DURATION_MS: Record<ToastDuration, number> = {
  short: 2000,
  long: 3500,
}

// iOS 没有 ToastAndroid，用这个轻量 toast 代替。
// 安卓继续走系统 ToastAndroid，这里只在 iOS 生效（由 tools.ts 的 toast() 分流）。
// 挂在 PageContent 里，所有屏共用；事件走 global.app_event.showToast。
export default memo(() => {
  const [info, setInfo] = useState<ToastInfo | null>(null)
  const [visible, setVisible] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const toastIdRef = useRef(0)
  const opacity = useRef(new Animated.Value(0)).current

  const hide = useCallback((id: number) => {
    Animated.timing(opacity, { toValue: 0, duration: 200, useNativeDriver: true }).start(() => {
      // 新 toast 来了就别藏它
      if (toastIdRef.current !== id) return
      setVisible(false)
      setInfo(null)
    })
  }, [opacity])

  const show = useCallback((message: string, duration: ToastDuration, position: ToastPosition) => {
    const id = ++toastIdRef.current
    if (timerRef.current) clearTimeout(timerRef.current)
    setInfo({ message, duration, position })
    setVisible(true)
    Animated.timing(opacity, { toValue: 1, duration: 150, useNativeDriver: true }).start()
    timerRef.current = setTimeout(() => { hide(id) }, DURATION_MS[duration])
  }, [hide, opacity])

  useEffect(() => {
    const handler = (message: string, duration: ToastDuration, position: ToastPosition) => {
      show(message, duration, position)
    }
    global.app_event.on('showToast', handler)
    return () => {
      global.app_event.off('showToast', handler)
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [show])

  if (!visible || !info) return null

  const positionStyle = info.position == 'top'
    ? { top: 110 }
    : info.position == 'center'
      ? { top: '50%', marginTop: -22 }
      : { bottom: 110 }

  return (
    <Animated.View pointerEvents="none" style={[styles.container, positionStyle, { opacity }]}>
      <View style={styles.pill}>
        <Text style={styles.text} size={14} color="#fff">{info.message}</Text>
      </View>
    </Animated.View>
  )
}, () => true)

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 999,
  },
  pill: {
    backgroundColor: 'rgba(0,0,0,0.8)',
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 10,
    maxWidth: '85%',
  },
  text: {
    textAlign: 'center',
  },
})
