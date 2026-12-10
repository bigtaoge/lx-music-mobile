import { useEffect, useRef } from 'react'
import { Platform } from 'react-native'
import { useHorizontalMode } from '@/utils/hooks'
import { useSettingValue } from '@/store/setting/hook'
import PageContent from '@/components/PageContent'
import DrawerLayoutFixed, { type DrawerLayoutFixedType } from '@/components/common/DrawerLayoutFixed'
import { setComponentId } from '@/core/common'
import { COMPONENT_IDS } from '@/config/constant'
import Vertical from './Vertical'
import Horizontal from './Horizontal'
import DrawerNav from './Vertical/DrawerNav'
import { navigations } from '@/navigation'
import settingState from '@/store/setting/state'
import { scaleSizeW } from '@/utils/pixelRatio'

const MAX_WIDTH = scaleSizeW(300)


interface Props {
  componentId: string
}


export default ({ componentId }: Props) => {
  const isHorizontalMode = useHorizontalMode()
  // iOS 抽屉提到这里：首页这一层旋转时不卸载，抽屉的订阅和开关状态就不会
  // 跟着竖屏树一起销毁重建——原来抽屉长在竖屏 Content 里，转横屏整棵卸载、
  // 转回来重建后三横杠就点不开了，必须重开 App 才恢复。
  // 安卓保持原样（抽屉仍在竖屏 Content 里），这里只在 iOS 接管。
  const drawer = useRef<DrawerLayoutFixedType>(null)
  const drawerLayoutPosition = useSettingValue('common.drawerLayoutPosition')

  useEffect(() => {
    if (Platform.OS != 'ios') return
    const changeVisible = (visible: boolean) => {
      if (visible) {
        drawer.current?.openDrawer()
      } else {
        drawer.current?.closeDrawer()
      }
    }

    global.app_event.on('changeMenuVisible', changeVisible)

    return () => {
      global.app_event.off('changeMenuVisible', changeVisible)
    }
  }, [])

  // 转到横屏时把竖屏抽屉收起来：横屏左侧本来就有常驻导航栏，
  // 抽屉再浮在上面会挡住它；转回竖屏后点三横杠能重新打开。
  useEffect(() => {
    if (Platform.OS != 'ios' || !isHorizontalMode) return
    drawer.current?.closeDrawer()
  }, [isHorizontalMode])

  useEffect(() => {
    setComponentId(COMPONENT_IDS.home, componentId)
    // eslint-disable-next-line react-hooks/exhaustive-deps

    if (settingState.setting['player.startupPushPlayDetailScreen']) {
      navigations.pushPlayDetailScreen(componentId, true)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const navigationView = () => <DrawerNav />

  // 安卓：抽屉仍在竖屏 Content 里，这里不动
  if (Platform.OS != 'ios') {
    return (
      <PageContent>
        {
          isHorizontalMode
            ? <Horizontal />
            : <Vertical />
        }
      </PageContent>
    )
  }

  return (
    <PageContent>
      <DrawerLayoutFixed
        ref={drawer}
        widthPercentage={0.7}
        widthPercentageMax={MAX_WIDTH}
        visibleNavNames={[COMPONENT_IDS.home]}
        drawerPosition={drawerLayoutPosition}
        renderNavigationView={navigationView}
      >
        {
          isHorizontalMode
            ? <Horizontal />
            : <Vertical />
        }
      </DrawerLayoutFixed>
    </PageContent>
  )
}
