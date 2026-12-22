import { memo, useEffect, useRef } from 'react'
import { Animated, Easing } from 'react-native'
import Image from '@/components/common/Image'
import { useSettingValue } from '@/store/setting/hook'
import { useIsPlay } from '@/store/player/hook'

// 一圈时长（毫秒）
const ROTATE_DURATION = 20000

// 当前角度（圈数）放模块级共享：竖屏/横屏是两棵树，转屏会卸载重挂，
// 退出播放页再进来也一样；角度只存组件实例里就会跳回 0 度。
// 新实例挂载时用它初始化 angleRef 和 Animated.Value，接着原来的角度转。
let sharedAngle = 0

export default memo(({ url, size, nativeID }: {
  url?: string | number | null
  size: number
  nativeID?: string
}) => {
  const shape = useSettingValue('playDetail.style.picShape')
  const isPlay = useIsPlay()
  const isCircle = shape == 'circle'

  // 初始值同步模块级角度，转屏/重进不跳回 0 度
  const rotate = useRef(new Animated.Value(sharedAngle)).current
  // 当前角度（圈数）。不靠 Animated.Value 监听回读：useNativeDriver 下
  // 监听回调不保证送达，读到旧值会让下一段 toValue 等于当前角度而停转。
  // 角度全程确定性计算：段终点已知，暂停时按已播时长算冻结角。
  const angleRef = useRef(sharedAngle)

  useEffect(() => {
    // 渲染时读到的 sharedAngle 可能是旧值：转屏时新实例先渲染、
    // 旧实例的卸载清理后执行，最新角度是清理时才写入的。
    // React 先跑全部被动清理再跑新 effect，这里重新取一次才是最新值。
    angleRef.current = sharedAngle
    rotate.setValue(sharedAngle)
    if (!isCircle || !isPlay) return
    let stopped = false
    let anim: Animated.CompositeAnimation | null = null
    let segment: { from: number, to: number, startAt: number, duration: number } | null = null
    let watchdog: ReturnType<typeof setInterval> | null = null
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    // 代次令牌：看门狗重排后，旧动画的回调作废，避免双段并发
    let generation = 0

    const currentAngle = () => {
      if (!segment) return angleRef.current
      const elapsed = Date.now() - segment.startAt
      const ratio = Math.min(Math.max(elapsed / segment.duration, 0), 1)
      return segment.from + (segment.to - segment.from) * ratio
    }

    const run = () => {
      if (stopped) return
      const from = angleRef.current
      // 转到下一个整数圈，时长按剩余角度比例，速度恒定一圈 20 秒
      const to = Math.floor(from) + 1
      const duration = Math.max((to - from) * ROTATE_DURATION, 1)
      // 先把原生值同步到确定角度，避免与原生动画的实际位置漂移
      rotate.setValue(from)
      segment = { from, to, startAt: Date.now(), duration }
      const gen = ++generation
      anim = Animated.timing(rotate, {
        toValue: to,
        duration,
        easing: Easing.linear,
        useNativeDriver: true,
      })
      anim.start(({ finished }) => {
        if (stopped || gen != generation) return
        // 段终点角度是确定的，不依赖监听回读
        angleRef.current = finished ? to : currentAngle()
        sharedAngle = angleRef.current
        segment = null
        if (finished) {
          run()
        } else {
          // 被打断也续跑自愈，不等 isPlay 变化；稍延迟防异常时忙循环
          retryTimer = setTimeout(run, 100)
        }
      })
    }

    run()

    // 看门狗：切后台/原生动画异常导致回调丢失时，段超时未结束就重排
    watchdog = setInterval(() => {
      if (stopped || !segment) return
      if (Date.now() - segment.startAt > segment.duration + 3000) {
        angleRef.current = currentAngle()
        sharedAngle = angleRef.current
        segment = null
        generation++
        anim?.stop()
        run()
      }
    }, 5000)

    return () => {
      stopped = true
      generation++
      if (watchdog) clearInterval(watchdog)
      if (retryTimer) clearTimeout(retryTimer)
      // 暂停/切歌/卸载：按已播时长算冻结角，停在当前角度；
      // 取小数部分存模块级，角度不无限增长，转屏/重进接着转
      angleRef.current = currentAngle() % 1
      sharedAngle = angleRef.current
      segment = null
      anim?.stop()
      rotate.setValue(angleRef.current)
    }
  }, [isCircle, isPlay, rotate])

  if (!isCircle) {
    return <Image url={url} nativeID={nativeID} style={{ width: size, height: size, borderRadius: 2 }} />
  }

  const spin = rotate.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
    extrapolate: 'extend',
  })

  return (
    <Animated.View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        overflow: 'hidden',
        transform: [{ rotate: spin }],
      }}
    >
      <Image url={url} nativeID={nativeID} style={{ width: size, height: size, borderRadius: size / 2 }} />
    </Animated.View>
  )
})
