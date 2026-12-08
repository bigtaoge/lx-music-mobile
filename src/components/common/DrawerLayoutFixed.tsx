import { forwardRef, useCallback, useImperativeHandle, useRef, useState } from 'react'
import { DrawerLayoutAndroid, type DrawerLayoutAndroidProps, View, type LayoutChangeEvent, Modal, Animated, TouchableOpacity, Platform } from 'react-native'
// import { getWindowSise } from '@/utils/tools'
import { usePageVisible } from '@/store/common/hook'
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

const DrawerLayoutFixed = forwardRef<DrawerLayoutFixedType, Props>(({ visibleNavNames, widthPercentage, widthPercentageMax, children, drawerPosition, renderNavigationView, ...props }, ref) => {
  const drawerLayoutRef = useRef<DrawerLayoutAndroid>(null)
  const [w, setW] = useState<number | `${number}%`>('100%')
  const [drawerWidth, setDrawerWidth] = useState(0)
  const changedRef = useRef({ width: 0, changed: false })
  // iOS 抽屉状态（DrawerLayoutAndroid 是安卓专用的，iOS 上不存在）
  const [iosVisible, setIosVisible] = useState(false)
  const slideAnim = useRef(new Animated.Value(0)).current

  const fixDrawerWidth = useCallback(() => {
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

  const closeIosDrawer = useCallback(() => {
    Animated.timing(slideAnim, { toValue: 0, duration: 200, useNativeDriver: true }).start(() => {
      setIosVisible(false)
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
    } else {
      const width = e.nativeEvent.layout.width
      if (changedRef.current.width == width) return
      changedRef.current.width = width

      // 重新设置面板宽度
      const wp = Math.floor(width * widthPercentage)
      // console.log(wp, widthPercentageMax)
      setDrawerWidth(widthPercentageMax ? Math.min(wp, widthPercentageMax) : wp)

      // 强制触发渲染以应用更改
      changedRef.current.changed = true
      setW(width - 1)
    }
  }, [widthPercentage, widthPercentageMax])

  // iOS：DrawerLayoutAndroid 是安卓专用的，iOS 上没有这个原生组件，
  // 点左上角菜单调 openDrawer 会报 undefined is not a function。
  // iOS 改用 Modal + 侧滑动画实现抽屉，安卓保持原样。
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
        <Modal
          visible={iosVisible}
          transparent
          animationType="none"
          onRequestClose={closeIosDrawer}
        >
          <View style={{ flex: 1, flexDirection: isRight ? 'row-reverse' : 'row' }}>
            <Animated.View style={{ width: drawerWidth, transform: [{ translateX }] }}>
              {renderNavigationView?.()}
            </Animated.View>
            <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={closeIosDrawer}>
              <Animated.View style={{ flex: 1, backgroundColor: '#000', opacity: backdropOpacity }} />
            </TouchableOpacity>
          </View>
        </Modal>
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
