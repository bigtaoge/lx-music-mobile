import { memo, useCallback, useRef, useEffect } from 'react'
import { type LayoutChangeEvent, StyleSheet, View, StatusBar, Dimensions, SafeAreaView, Platform } from 'react-native'
import commonState from '@/store/common/state'
import settingState from '@/store/setting/state'
import { setSafeAreaBottomHeight, setSafeAreaHorizontalInsets, setStatusbarHeight } from '@/core/common'
import { windowSizeTools, getWindowSize } from '@/utils/windowSizeTools'

// iOS 上 StatusBar.currentHeight 不存在（只有安卓有），所以原来在 iOS 上
// statusbarHeight 恒为 0，顶栏没有上边距，直接顶到状态栏/灵动岛下面，点不到。
// iOS 改用隐藏的 SafeAreaView 实测顶部安全区高度（无刘海 20 / 刘海 44 / 灵动岛 59）。
const safeAreaTopRef = { current: 0 }
const safeAreaBottomRef = { current: 0 }
const safeAreaHorizontalRef = { current: { left: 0, right: 0 } }

// 延迟自愈定时器放模块级共享：旋转会让 Vertical/Horizontal 整棵树切换，
// 旧 SizeView 卸载时若清掉自己的定时器，自愈就永远不执行。
// 共享定时器不随实例卸载取消；到期后以系统尺寸为准强制重新通知所有订阅者，
// 即使全局尺寸已经是对的，也能纠正通知过程中被跳过的组件。
let healTimers: Array<ReturnType<typeof setTimeout>> = []
const scheduleSizeHeal = () => {
  healTimers.forEach(timer => { clearTimeout(timer) })
  healTimers = []
  // 两段自愈：300ms 覆盖转屏动画期，800ms 覆盖旧页面卸载的迟到布局事件。
  // 只跑一段时，迟到事件在自愈之后把旧尺寸写回，就再没人纠正。
  for (const delay of [300, 800]) {
    healTimers.push(setTimeout(() => {
      const win = Dimensions.get('window')
      windowSizeTools.setWindowSize(win.width, win.height, true)
    }, delay))
  }
}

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
  // （首页靠它判断横竖屏、抽屉靠它算宽度）。
  const applySize = useCallback((winHeight: number, layout: { width: number, height: number }) => {
    dimensionsChangedRef.current = false
    // iOS 旋转竞态：多个页面（PlayDetail、其内嵌层、底下 Home）的 SizeView
    // 都会往全局尺寸里写，事件顺序不确定。写入前和系统窗口尺寸交叉校验：
    // 方向不一致时，这份布局和 Dimensions 缓存必有一方是旋转前的旧值，
    // 但分不清是哪一方（缓存也可能滞后于布局事件）。以前以缓存为准写入，
    // 缓存滞后时反而把旧尺寸写回全局、且自愈已跑完，界面永久卡在旧方向
    // （竖屏主页空白、播放条挤左下）。现在方向不一致就整份忽略，
    // 并调度两段自愈，等尺寸稳定后以系统尺寸为准强制纠正。
    const effectiveLayout = layout
    if (Platform.OS == 'ios') {
      const win = Dimensions.get('window')
      if ((layout.width > layout.height) != (win.width > win.height)) {
        scheduleSizeHeal()
        return
      }
    }
    // console.log(layout, size)
    sizeRef.current = [winHeight, effectiveLayout.height]
    const height = getStatusbarHeight(winHeight, effectiveLayout.height)

    if (currentHeightRef.current != height) {
      currentHeightRef.current = height
      setStatusbarHeight(height)
    }
    // console.log(layout, size)
    const currentSize = windowSizeTools.getSize()
    if (currentSize.width != effectiveLayout.width || currentSize.height != effectiveLayout.height) {
      windowSizeTools.setWindowSize(effectiveLayout.width, effectiveLayout.height)
    }
  }, [])
  const handleLayout = useCallback(({ nativeEvent: { layout } }: LayoutChangeEvent | { nativeEvent: { layout: { width: number, height: number } } }) => {
    // console.log('handleLayout')
    // iOS 不用门闩：门闩要求先收到 Dimensions 变化再接受布局事件，布局事件
    // 先到就被丢掉、之后又没新的布局事件，窗口尺寸就留在旧值、横竖屏判断跟着错。
    // iOS 上布局事件每次都应用（applySize 内部有尺寸比对，没变不会重复发）；
    // 安卓保持原样（门闩 + 原生取尺寸）。
    if (Platform.OS == 'ios') {
      applySize(Dimensions.get('window').height, layout)
      return
    }
    if (!dimensionsChangedRef.current) return
    void getWindowSize().then(size => {
      applySize(size.height, layout)
    })
  }, [applySize])
  // iOS：隐藏 SafeAreaView 里的子 View 的 layout.y 就是顶部安全区高度，
  // 测到后更新 statusbarHeight，各页顶栏自动下移。
  // 子 View 用 flex:1 撑满安全区后，窗口高 - layout.y - layout.height
  // 就是底部安全区高度（带 Home Indicator 的 iPhone 是 34），
  // 测到后更新 safeAreaBottomHeight，底部迷你播放条自动上抬。
  // 横屏时顶部安全区就是 0（刘海在左右两侧），要让 0 写进去，
  // 否则竖屏的 59 会留下来、顶上多出一大块空白；竖屏时顶部不可能是 0，
  // 首帧量到 0 是还没量出来，挡掉免得顶栏闪一下。
  // 左右安全区也在这里量：layout.x 就是左侧，窗口宽 - x - 宽就是右侧，
  // 横屏时内容左右各留出这点距离，不被刘海遮住；竖屏时两边都是 0。
  const handleSafeAreaLayout = useCallback(({ nativeEvent: { layout } }: LayoutChangeEvent) => {
    const top = Math.round(layout.y)
    const isLandscape = layout.width > layout.height
    if (top <= 0 && !isLandscape) return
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
    if (layout.width > 0) {
      const winWidth = Dimensions.get('window').width
      const left = Math.max(0, Math.round(layout.x))
      const right = Math.max(0, Math.round(winWidth - layout.x - layout.width))
      if (safeAreaHorizontalRef.current.left != left || safeAreaHorizontalRef.current.right != right) {
        safeAreaHorizontalRef.current = { left, right }
        setSafeAreaHorizontalInsets(left, right)
      }
    }
  }, [])

  useEffect(() => {
    // let timeout: NodeJS.Timeout | null = null
    const subscription = Dimensions.addEventListener('change', ({ window: win }) => {
      dimensionsChangedRef.current = true
      // iOS：布局事件可能先于 Dimensions 事件到、也可能之后再也不来，
      // 这里直接用系统尺寸应用一次兜底，保证最终尺寸一定是对的；安卓不动。
      if (Platform.OS == 'ios') {
        // 用事件载荷的尺寸，不读 Dimensions.get 缓存（动画期可能还是旧值）。
        applySize(win.height, { width: win.width, height: win.height })
        scheduleSizeHeal()
      }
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
  }, [applySize])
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

