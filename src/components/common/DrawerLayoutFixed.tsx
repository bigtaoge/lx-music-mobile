import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Dimensions, DrawerLayoutAndroid, type DrawerLayoutAndroidProps, View, type LayoutChangeEvent, Animated, TouchableOpacity, Platform } from 'react-native'
// import { getWindowSise } from '@/utils/tools'
import { usePageVisible } from '@/store/common/hook'
import { useWindowSize } from '@/utils/hooks'
import { type COMPONENT_IDS } from '@/config/constant'

interface Props extends DrawerLayoutAndroidProps {
  visibleNavNames: COMPONENT_IDS[]
  widthPercentage: number
  widthPercentageMax?: number
}

export interface DrawerLayoutFixedType {
  openDrawer: () => void
  closeDrawer: () => void
  fixWidth: () => void
}

const DrawerLayoutFixed = forwardRef<DrawerLayoutFixedType, Props>(({ visibleNavNames, widthPercentage, widthPercentageMax, children, drawerPosition, drawerBackgroundColor, renderNavigationView, ...props }, ref) => {
  const drawerLayoutRef = useRef<DrawerLayoutAndroid>(null)
  const [w, setW] = useState<number | `${number}%`>('100%')
  // 安卓：抽屉宽按容器宽度算（原逻辑，handleLayout 里量）。
  const [drawerWidthState, setDrawerWidth] = useState(0)
  // iOS：抽屉宽实时取窗口宽，容器量出来后按容器宽封顶——嵌套抽屉（我的歌单/
  // 歌单列表/排行榜）在横屏时所在的内容区比窗口窄，按窗口算会偏宽；
  // 容器还没量出来之前先用窗口宽顶着，避免抽屉宽为 0 打不开。
  const [containerWidth, setContainerWidth] = useState(0)
  const windowSize = useWindowSize()
  const winWidth = windowSize.width || Dimensions.get('window').width
  const windowBasedWidth = widthPercentageMax
    ? Math.min(Math.floor(winWidth * widthPercentage), widthPercentageMax)
    : Math.floor(winWidth * widthPercentage)
  const containerBasedWidth = containerWidth > 0
    ? (widthPercentageMax ? Math.min(Math.floor(containerWidth * widthPercentage), widthPercentageMax) : Math.floor(containerWidth * widthPercentage))
    : 0
  const drawerWidth = Platform.OS == 'ios' ? (containerBasedWidth > 0 ? containerBasedWidth : windowBasedWidth) : drawerWidthState
  const changedRef = useRef({ width: 0, changed: false })
  // iOS 抽屉状态（DrawerLayoutAndroid 是安卓专用的，iOS 上不存在）
  const [iosVisible, setIosVisible] = useState(false)
  const slideAnim = useRef(new Animated.Value(0)).current

  const fixDrawerWidth = useCallback(() => {
    // 安卓 DrawerLayoutAndroid 的宽度 hack；iOS 不需要
    if (Platform.OS == 'ios') return
    if (!changedRef.current.width) return
    changedRef.current.changed = true
    // console.log('usePageVisible', visible, changedRef.current.width)
    setW(changedRef.current.width - 1)
  }, [])

  // 修复 DrawerLayoutAndroid 在导航到其他屏幕再返回后无法打开的问题
  usePageVisible(visibleNavNames, useCallback((visible) => {
    if (!visible || !changedRef.current.width) return
    fixDrawerWidth()
  }, [fixDrawerWidth]))

  const openIosDrawer = useCallback(() => {
    setIosVisible(true)
    Animated.timing(slideAnim, { toValue: 1, duration: 250, useNativeDriver: true }).start()
  }, [slideAnim])

  // 卸载保护：关闭动画中途被打断（比如转屏/切页把组件卸了），
  // 旧动画的收尾回调仍会跑，不加 finished 判断会把新打开的抽屉又藏起来。
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const closeIosDrawer = useCallback(() => {
    Animated.timing(slideAnim, { toValue: 0, duration: 200, useNativeDriver: true }).start(({ finished }) => {
      if (finished && mountedRef.current) setIosVisible(false)
    })
  }, [slideAnim])

  useImperativeHandle(ref, () => ({
    openDrawer() {
      if (Platform.OS == 'ios') {
        openIosDrawer()
      } else {
        drawerLayoutRef.current?.openDrawer()
      }
    },
    closeDrawer() {
      if (Platform.OS == 'ios') {
        closeIosDrawer()
      } else {
        drawerLayoutRef.current?.closeDrawer()
      }
    },
    fixWidth() {
      fixDrawerWidth()
    },
  }), [fixDrawerWidth, openIosDrawer, closeIosDrawer])


  const handleLayout = useCallback((e: LayoutChangeEvent) => {
    // console.log('handleLayout', e.nativeEvent.layout.width, changedRef.current.width)
    if (changedRef.current.changed) {
      // setW(e.nativeEvent.layout.width - 1)
      setW('100%')
      changedRef.current.changed = false
      return
    }
    const width = e.nativeEvent.layout.width
    if (changedRef.current.width == width) return
    changedRef.current.width = width
    // 容器宽度（iOS 抽屉宽封顶用）：量出来就记下
    setContainerWidth(width)
    // iOS：抽屉宽已改实时取窗口宽（再按容器封顶），这里只量容器宽，不做安卓那套抖动
    if (Platform.OS == 'ios') return
    // 重新设置面板宽度
    const wp = Math.floor(width * widthPercentage)
    // console.log(wp, widthPercentageMax)
    setDrawerWidth(widthPercentageMax ? Math.min(wp, widthPercentageMax) : wp)
    // 强制触发渲染以应用更改
    changedRef.current.changed = true
    setW(width - 1)
  }, [widthPercentage, widthPercentageMax])

  // iOS：DrawerLayoutAndroid 是安卓专用的，iOS 上没有这个原生组件，
  // 点左上角菜单调 openDrawer 会报 undefined is not a function。
  // iOS 改用常驻挂载的绝对定位覆盖层 + 侧滑动画实现抽屉，安卓保持原样。
  if (Platform.OS == 'ios') {
    const isRight = drawerPosition == 'right'
    const translateX = slideAnim.interpolate({
      inputRange: [0, 1],
      outputRange: [isRight ? drawerWidth : -drawerWidth, 0],
    })
    const backdropOpacity = slideAnim.interpolate({
      inputRange: [0, 1],
      outputRange: [0, 0.5],
    })
    return (
      <View
        onLayout={handleLayout}
        style={{ width: w, flex: 1 }}
      >
        <View style={{ marginRight: w == '100%' ? 0 : -1, flex: 1 }}>
          {children}
        </View>
        {/* 不能用 Modal：Modal 关闭时子组件会被卸载，抽屉内容（我的列表/歌单标签）
            靠打开事件做懒初始化，挂载时事件已经发完了，内容永远不渲染，
            只剩右侧遮罩。改成常驻挂载的绝对定位覆盖层，和安卓
            DrawerLayoutAndroid 一样内容一直在，关闭时 display:none 隐藏。 */}
        <View
          pointerEvents={iosVisible ? 'auto' : 'none'}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            flexDirection: isRight ? 'row-reverse' : 'row',
            display: iosVisible ? 'flex' : 'none',
          }}
        >
          <Animated.View style={{ width: drawerWidth, backgroundColor: drawerBackgroundColor, transform: [{ translateX }] }}>
            {renderNavigationView?.()}
          </Animated.View>
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={closeIosDrawer}>
            <Animated.View style={{ flex: 1, backgroundColor: '#000', opacity: backdropOpacity }} />
          </TouchableOpacity>
        </View>
      </View>
    )
  }

  return (
    <View
      onLayout={handleLayout}
      style={{ width: w, flex: 1 }}
    >
      <DrawerLayoutAndroid
        ref={drawerLayoutRef}
        keyboardDismissMode="on-drag"
        drawerWidth={drawerWidth}
        drawerPosition={drawerPosition}
        renderNavigationView={renderNavigationView}
        {...props}
      >
        <View style={{ marginRight: w == '100%' ? 0 : -1, flex: 1 }}>
          {children}
        </View>
      </DrawerLayoutAndroid>
    </View>
  )
})

// const styles = createStyle({
//   container: {
//     flex: 1,
//   },
// })

export default DrawerLayoutFixed
