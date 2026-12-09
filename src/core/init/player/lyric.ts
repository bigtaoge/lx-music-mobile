import { Platform } from 'react-native'
import { init as initLyricPlayer, toggleTranslation, toggleRoma, play, pause, stop, setLyric, setPlaybackRate } from '@/core/lyric'
import { updateSetting } from '@/core/common'
import { onDesktopLyricPositionChange, showDesktopLyric, onLyricLinePlay, showRemoteLyric } from '@/core/desktopLyric'
import playerState from '@/store/player/state'
import { updateNowPlayingTitles } from '@/plugins/player/utils'
import { setLastLyric } from '@/core/player/playInfo'
import { addPlayHook } from '@/plugins/lyric'
import { delayUpdateMusicInfo } from '@/plugins/player/playList'

const updateRemoteLyric = async(lrc?: string) => {
  setLastLyric(lrc)
  if (lrc == null) {
    void updateNowPlayingTitles({
      title: playerState.musicInfo.name,
      artist: playerState.musicInfo.singer ?? '',
      album: playerState.musicInfo.album ?? '',
    })
  } else {
    void updateNowPlayingTitles({
      title: lrc,
      artist: `${playerState.musicInfo.name}${playerState.musicInfo.singer ? ` - ${playerState.musicInfo.singer}` : ''}`,
      album: playerState.musicInfo.album ?? '',
    })
  }
}

// iOS 逐行歌词推 Now Playing（只在 iOS 用，见下面 init 里的分支）：
// 逐行歌词本来是靠 onLyricLinePlay 订阅原生 LyricModule 的 'lyric-line-play'
// 事件，但 LyricModule 是安卓专用的悬浮歌词模块，iOS 上根本没有，
// lyricDesktop.ts 里它直接返回空的取消函数，所以这个回调在 iOS 上永远不触发，
// updateRemoteLyric 从没跑过，灵动岛/锁屏也就永远收不到逐行歌词。
// 改用 JS 歌词引擎自己的 play hook（plugins/lyric.ts 的 addPlayHook）：
// 每行切换时更新 lastLyric 并重发 Now Playing——updateMetaInfo 在 iOS 上
// 标题永远是歌名、artist 取 lastLyric，所以灵动岛上歌名不动，副标题逐行变歌词。
// 注意不能调 updateRemoteLyric：它走的 updateNowPlayingTitles 在 iOS 原生层
// 根本不存在（fork 的 RNTrackPlayer.swift 里没有这个方法），调了会报错。
const handleJsLyricLinePlay = (line: number, text: string) => {
  if (line < 0) {
    // 歌词刚加载/清空：清掉上一首残留的行，等新行或切歌时的 updateMetaInfo 重置
    setLastLyric(undefined)
    return
  }
  if (!text) return
  setLastLyric(text)
  void delayUpdateMusicInfo(playerState.musicInfo)
}

export default async(setting: LX.AppSetting) => {
  await initLyricPlayer()
  await Promise.all([
    setPlaybackRate(setting['player.playbackRate']),
    toggleTranslation(setting['player.isShowLyricTranslation']),
    toggleRoma(setting['player.isShowLyricRoma']),
  ])

  if (setting['desktopLyric.enable']) {
    showDesktopLyric().catch(() => {
      updateSetting({ 'desktopLyric.enable': false })
    })
  }
  if (setting['player.isShowBluetoothLyric']) {
    showRemoteLyric(true).catch(() => {
      updateSetting({ 'player.isShowBluetoothLyric': false })
    })
  }
  onDesktopLyricPositionChange(position => {
    updateSetting({
      'desktopLyric.position.x': position.x,
      'desktopLyric.position.y': position.y,
    })
  })
  if (Platform.OS == 'ios') {
    // iOS：onLyricLinePlay 订阅的是原生 LyricModule，iOS 上不存在所以永远不触发，
    // 改用 JS 歌词引擎的 play hook 驱动逐行歌词进灵动岛/锁屏。
    addPlayHook(handleJsLyricLinePlay)
  } else {
    onLyricLinePlay(({ text, extendedLyrics }) => {
      if (!text && !playerState.isPlay) {
        void updateRemoteLyric()
      } else {
        void updateRemoteLyric(text)
      }
    })
  }


  global.app_event.on('play', play)
  global.app_event.on('pause', pause)
  global.app_event.on('stop', stop)
  global.app_event.on('error', pause)
  global.app_event.on('musicToggled', stop)
  global.app_event.on('lyricUpdated', setLyric)
}
