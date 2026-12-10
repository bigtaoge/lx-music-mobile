import { memo, useCallback, useRef, useEffect } from 'react'
import { type LayoutChangeEvent, StyleSheet, View, StatusBar, Dimensions, SafeAreaView, Platform } from 'react-native'
import commonState from '@/store/common/state'
import settingState from '@/store/setting/state'
import { setSafeAreaBottomHeight, setStatusbarHeight } from '@/core/common'
import { windowSizeTools, getWindowSize } from '@/utils/windowSizeTools'

// iOS 上 StatusBar.currentHeight 不存在（只有安卓有），所以原来在 iOS 上
// statusbarHeight 恒为 0，顶栏没有上边距，直接顶到状态栏/灵动岛下面，点不到。
// iOS 改用隐藏的 SafeAreaView 实测顶部安全区高度（无刘海 20 / 刘海 44 / 灵动岛 59）。
const safeAreaTopRef = { current: 0 }
const safeAreaBottomRef = { current: 0 }

const getStatusbarHeight = (winHeight: number, layoutHeight: number) => {
  if (Platform.OS == 'ios') return safeAreaTopRef.current
  const height = (!settingState.setting['common.alwaysKeepStatusbarHeight'] &&
          parseFloat(winHeight.toFixed(2)) >= parseFloat(layoutHeight.toFixed(2)))
    ? 0
    : (StatusBar.currentHeight ?? 0)

  return height
}

export default memo(() => {
  const currentHeightRef = useRef(commonState.statusbarHeight)
  const sizeRef = useRef([0, 0])
  const dimensionsChangedRef = useRef(true)
  // 窗口尺寸变化后（转屏）：更新状态栏高度，并把新尺寸发给全 App
  //（首页靠它判断横竖屏、抽屉靠它算宽度）。
  const applySize = useCallback((winHeight: number, layout: { width: number, height: number }) => {
    dimensionsChangedRef.current = false
    // console.log(layout, size)
    sizeRef.current = [winHeight, layout.height]
    const height = getStatusbarHeight(winHeight, layout.height)

    if (currentHeightRef.current != height) {
      currentHeightRef.current = height
      setStatusbarHeight(height)
    }
    // console.log(layout, size)
    const currentSize = windowSizeTools.getSize()
    if (currentSize.width != layout.width || currentSize.height != layout.height) {
      windowSizeTools.setWindowSize(layout.width, layout.height)
    }
  }, [])
  const handleLayout = useCallback(({ nativeEvent: { layout } }: LayoutChangeEvent | { nativeEvent: { layout: { width: number, height: number } } }) => {
    // console.log('handleLayout')
    if (!dimensionsChangedRef.current) return
    // iOS：getWindowSize 在 iOS 上本来就回退到 Dimensions（见 nativeModules/utils.ts，
    // 返回的正是 Dimensions 的宽高乘 scale 再除 scale），异步包一层只会拖后切换，
    // 改成同步读，旋转切换少一次往返；安卓保持原样走原生取尺寸。
    if (Platform.OS == 'ios') {
      applySize(Dimensions.get('window').height, layout)
      return
    }
    void getWindowSize().then(size => {
      applySize(size.height, layout)
    })
  }, [applySize])
  // iOS：隐藏 SafeAreaView 里的子 View 的 layout.y 就是顶部安全区高度，
  // 测到后更新 statusbarHeight，各页顶栏自动下移。
  // 子 View 用 flex:1 撑满安全区后，窗口高 - layout.y - layout.height
  // 就是底部安全区高度（带 Home Indicator 的 iPhone 是 34），
  // 测到后更新 safeAreaBottomHeight，底部迷你播放条自动上抬。
  const handleSafeAreaLayout = useCallback(({ nativeEvent: { layout } }: LayoutChangeEvent) => {
    const top = Math.round(layout.y)
    if (top <= 0) return
    safeAreaTopRef.current = top
    if (currentHeightRef.current != top) {
      currentHeightRef.current = top
      setStatusbarHeight(top)
    }
    // 高度为 0 说明还没量出来（首帧可能），先不更新底部，等下一帧
    if (layout.height > 0) {
      const bottom = Math.max(0, Math.round(Dimensions.get('window').height - layout.y - layout.height))
      if (safeAreaBottomRef.current != bottom) {
        safeAreaBottomRef.current = bottom
        setSafeAreaBottomHeight(bottom)
      }
    }
  }, [])

  useEffect(() => {
    // let timeout: NodeJS.Timeout | null = null
    const subscription = Dimensions.addEventListener('change', () => {
      dimensionsChangedRef.current = true
      // if (timeout) clearTimeout(timeout)
      // timeout = setTimeout(() => {
      //   timeout = null
      //   viewRef.current?.measureInWindow((x, y, width, height) => {
      //     handleLayout({ nativeEvent: { layout: { width, height } } })
      //   })
      // }, 100)
    })

    const handleSettingUpdate = (keys: Array<keyof LX.AppSetting>) => {
      if (!keys.includes('common.alwaysKeepStatusbarHeight') || !sizeRef.current[1]) return
      const height = getStatusbarHeight(sizeRef.current[0], sizeRef.current[1])

      if (currentHeightRef.current != height) {
        currentHeightRef.current = height
        setStatusbarHeight(height)
      }
    }
    global.state_event.on('configUpdated', handleSettingUpdate)

    return () => {
      subscription.remove()
      global.state_event.off('configUpdated', handleSettingUpdate)
    }
  }, [])
  return (
    <>
      <View style={StyleSheet.absoluteFill} onLayout={handleLayout} />
      {Platform.OS == 'ios'
        ? (
          <SafeAreaView style={styles.iosMeasure} pointerEvents="none">
            <View style={{ flex: 1 }} onLayout={handleSafeAreaLayout} />
          </SafeAreaView>
          )
        : null}
    </>
  )
}, () => true)

const styles = StyleSheet.create({
  iosMeasure: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0,
  },
})

