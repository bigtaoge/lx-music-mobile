import { AppState, BackHandler, Dimensions, NativeEventEmitter, NativeModules, Platform } from 'react-native'

const { UtilsModule } = NativeModules
const isIOS = Platform.OS === 'ios'

// UtilsModule 在 iOS/Android 均有原生实现（见 ios/LxMusicMobile/AppDelegate.mm）。
// 以下导出对 iOS 上不存在/不适用的方法做平台守卫，统一降级以避免调用 undefined。

export const exitApp = (): void => {
  // iOS 退出应用须走 RN 标准出口（BackHandler.exitApp 在 iOS 为 no-op）
  BackHandler.exitApp()
}

export const getSupportedAbis = isIOS
  ? (async (): Promise<string[]> => [])
  : (UtilsModule.getSupportedAbis as () => Promise<string[]>)

export const installApk = isIOS
  ? (_filePath: string, _fileProviderAuthority: string): void => {}
  : (filePath: string, fileProviderAuthority: string) =>
      UtilsModule.installApk(filePath, fileProviderAuthority)

export const screenkeepAwake = () => {
  if (global.lx.isScreenKeepAwake) return
  global.lx.isScreenKeepAwake = true
  // iOS/Android 均有 UtilsModule.screenkeepAwake 原生实现（iOS 用 idleTimerDisabled 保持常亮）
  UtilsModule.screenkeepAwake?.()
}
export const screenUnkeepAwake = () => {
  // console.log('screenUnkeepAwake')
  if (!global.lx.isScreenKeepAwake) return
  global.lx.isScreenKeepAwake = false
  UtilsModule.screenUnkeepAwake?.()
}

export const getWIFIIPV4Address = isIOS
  ? (async (): Promise<string> => '')
  : (UtilsModule.getWIFIIPV4Address as () => Promise<string>)

export const getDeviceName = async(): Promise<string> => {
  if (isIOS) return 'iPhone'
  return UtilsModule.getDeviceName().then((deviceName: string) => deviceName || 'Unknown')
}

export const isNotificationsEnabled = isIOS
  ? (async (): Promise<boolean> => true)
  : (UtilsModule.isNotificationsEnabled as () => Promise<boolean>)

export const requestNotificationPermission = async() => new Promise<boolean>((resolve) => {
  if (isIOS) {
    // iOS 走系统标准通知授权，此处视为已授权（具体授权由系统弹窗处理）
    resolve(true)
    return
  }
  let subscription = AppState.addEventListener('change', (state) => {
    if (state != 'active') return
    subscription.remove()
    setTimeout(() => {
      void isNotificationsEnabled().then(resolve)
    }, 1000)
  })
  UtilsModule.openNotificationPermissionActivity().then((result: boolean) => {
    if (result) return
    subscription.remove()
    resolve(false)
  })
})

export const shareText = async(shareTitle: string, title: string, text: string): Promise<void> => {
  if (isIOS) {
    // iOS 使用系统分享面板由调用方兜底，此处不调用不存在的原生模块
    return
  }
  UtilsModule.shareText(shareTitle, title, text)
}

export const getSystemLocales = async(): Promise<string> => {
  if (isIOS) {
    try {
      // RN 0.7x 提供 SettingsManager；旧版本回退到本地化
      const SettingsManager = (NativeModules as any).SettingsManager
      if (SettingsManager?.settings?.AppleLocale) return SettingsManager.settings.AppleLocale as string
      if (SettingsManager?.settings?.AppleLanguages?.[0]) return SettingsManager.settings.AppleLanguages[0] as string
    } catch {}
    return 'zh-CN'
  }
  return UtilsModule.getSystemLocales()
}

export const onScreenStateChange = (handler: (state: 'ON' | 'OFF') => void): () => void => {
  if (isIOS) return () => {}
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
  const eventEmitter = new NativeEventEmitter(UtilsModule)
  const eventListener = eventEmitter.addListener('screen-state', event => {
    handler(event.state as 'ON' | 'OFF')
  })

  return () => {
    eventListener.remove()
  }
}

export const getWindowSize = async(): Promise<{ width: number, height: number }> => {
  // iOS 未实现 UtilsModule.getWindowSize，回退到 Dimensions
  if (Platform.OS !== 'android' || !UtilsModule?.getWindowSize) {
    const { width, height, scale } = Dimensions.get('window')
    return { width: width * scale, height: height * scale }
  }
  return UtilsModule.getWindowSize()
}

export const onWindowSizeChange = (handler: (size: { width: number, height: number }) => void): () => void => {
  if (isIOS) return () => {}
  UtilsModule.listenWindowSizeChanged()
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
  const eventEmitter = new NativeEventEmitter(UtilsModule)
  const eventListener = eventEmitter.addListener('screen-size-changed', event => {
    handler(event as { width: number; height: number })
  })

  return () => {
    eventListener.remove()
  }
}

export const isIgnoringBatteryOptimization = async(): Promise<boolean> => {
  if (isIOS) return true
  return UtilsModule.isIgnoringBatteryOptimization()
}

export const requestIgnoreBatteryOptimization = async() => new Promise<boolean>((resolve) => {
  if (isIOS) {
    resolve(true)
    return
  }
  let subscription = AppState.addEventListener('change', (state) => {
    if (state != 'active') return
    subscription.remove()
    setTimeout(() => {
      void isIgnoringBatteryOptimization().then(resolve)
    }, 1000)
  })
  UtilsModule.requestIgnoreBatteryOptimization().then((result: boolean) => {
    if (result) return
    subscription.remove()
    resolve(false)
  })
})
