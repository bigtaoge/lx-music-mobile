import { memo } from 'react'
import { Platform, requireNativeComponent, View } from 'react-native'
import { useTheme } from '@/store/theme/hook'
import { scaleSizeH } from '@/utils/pixelRatio'
import { HEADER_HEIGHT as _HEADER_HEIGHT } from '@/config/constant'

// iOS 输出设备选择（扬声器/耳机/AirPlay），原生 AVRoutePickerView
// 原生实现见 ios/LxMusicMobile/AppDelegate.mm 的 LXRoutePickerManager
const NativeRoutePicker = Platform.OS == 'ios'
  ? requireNativeComponent<{ tintColor?: string, activeTintColor?: string, style?: object }>('LXRoutePicker')
  : null

const SIZE = scaleSizeH(_HEADER_HEIGHT)

export default memo(() => {
  const theme = useTheme()
  if (!NativeRoutePicker) return null
  return (
    <View style={{ width: SIZE, height: '100%', justifyContent: 'center', alignItems: 'center', flex: 0 }}>
      <NativeRoutePicker
        tintColor={theme['c-font']}
        activeTintColor={theme['c-primary-font-active']}
        style={{ width: SIZE, height: SIZE }}
      />
    </View>
  )
})
