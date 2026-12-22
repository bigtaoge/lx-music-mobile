import { memo, useEffect, useRef } from 'react'
import { Animated, Easing } from 'react-native'
import Image from '@/components/common/Image'
import { useSettingValue } from '@/store/setting/hook'
import { useIsPlay } from '@/store/player/hook'

// 一圈时长（毫秒）
const ROTATE_DURATION = 20000

export default memo(({ url, size, nativeID }: {
  url?: string | number | null
  size: number
  nativeID?: string
}) => {
  const shape = useSettingValue('playDetail.style.picShape')
  const isPlay = useIsPlay()
  const isCircle = shape == 'circle'

  const rotate = useRef(new Animated.Value(0)).current
  const rotateValue = useRef(0)

  useEffect(() => {
    const id = rotate.addListener(({ value }) => {
      rotateValue.current = value
    })
    return () => { rotate.removeListener(id) }
  }, [rotate])

  useEffect(() => {
    if (!isCircle || !isPlay) return
    let stopped = false
    let anim: Animated.CompositeAnimation | null = null
    // 从当前角度继续转：每段转一圈，角度累加不回跳；暂停时 stop 冻结在当前角度
    const run = () => {
      if (stopped) return
      anim = Animated.timing(rotate, {
        toValue: rotateValue.current + 1,
        duration: ROTATE_DURATION,
        easing: Easing.linear,
        useNativeDriver: true,
      })
      anim.start(({ finished }) => {
        if (finished) run()
      })
    }
    run()
    return () => {
      stopped = true
      anim?.stop()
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
