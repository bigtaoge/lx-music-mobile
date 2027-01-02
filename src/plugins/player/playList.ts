import TrackPlayer from 'react-native-track-player'
import { NativeModules, Platform } from 'react-native'
import BackgroundTimer from 'react-native-background-timer'
import { defaultUrl } from '@/config'
// import { action as playerAction } from '@/store/modules/player'
import settingState from '@/store/setting/state'
import playerState from '@/store/player/state'


const list: LX.Player.Track[] = []

const defaultUserAgent = 'Mozilla/5.0 (Linux; Android 10; Pixel 3) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.79 Mobile Safari/537.36'
const httpRxp = /^(https?:\/\/.+|\/.+)/

export const state = {
  isPlaying: false,
  prevDuration: -1,
}

// Now Playing 的播放速率以 JS 侧播放意图 playerState.isPlay 为准，
// 不能用 TrackPlayer.getState()：真机实测播放中它也会报非 Playing
// （逐行歌词每行都在重写，岛上却一直停在三角），速率被写成 0。
// playerState.isPlay 由 play/pause/stop/error 事件维护，和 App 内
// 播放按钮同一数据源，按钮是对的就以它为准。
const resolvePlayingState = async(): Promise<boolean> => {
  state.isPlaying = playerState.isPlay
  return state.isPlaying
}

// iOS 上 track-player 的 JS 包装层把原生返回的秒数又除以 1000，
// getDuration()/getPosition() 拿到的是“秒 / 1000”，不能直接用。
// 这里直接读原生模块，拿到的是真正的秒数（和 utils.ts 的
// getAccuratePosition/getAccurateDuration 同一路）。
// 不从 utils.ts 引，是为了避开 utils.ts → playList.ts 的循环引用。
const getNativePositionSeconds = async(): Promise<number> => {
  if (Platform.OS == 'ios') {
    const NativeTrackPlayerModule = NativeModules.TrackPlayerModule as { getPosition?: () => Promise<number> } | undefined
    if (typeof NativeTrackPlayerModule?.getPosition == 'function') {
      return NativeTrackPlayerModule.getPosition()
    }
  }
  return TrackPlayer.getPosition()
}
const getNativeDurationSeconds = async(): Promise<number> => {
  if (Platform.OS == 'ios') {
    const NativeTrackPlayerModule = NativeModules.TrackPlayerModule as { getDuration?: () => Promise<number> } | undefined
    if (typeof NativeTrackPlayerModule?.getDuration == 'function') {
      return NativeTrackPlayerModule.getDuration()
    }
  }
  return TrackPlayer.getDuration()
}

const formatMusicInfo = (musicInfo: LX.Player.PlayMusic) => {
  return 'progress' in musicInfo ? {
    id: musicInfo.id,
    pic: musicInfo.metadata.musicInfo.meta.picUrl,
    name: musicInfo.metadata.musicInfo.name,
    singer: musicInfo.metadata.musicInfo.singer,
    album: musicInfo.metadata.musicInfo.meta.albumName,
  } : {
    id: musicInfo.id,
    pic: musicInfo.meta.picUrl,
    name: musicInfo.name,
    singer: musicInfo.singer,
    album: musicInfo.meta.albumName,
  }
}

const getCurrentFullLyric = (targetId: string | null) => {
  return (settingState.setting['player.isShowBluetoothFullLyric'] && targetId &&
      playerState.musicInfo.id == targetId && playerState.musicInfo.lrc)
    ? playerState.musicInfo.lrc
    : undefined
}

const buildTracks = (musicInfo: LX.Player.PlayMusic, url?: LX.Player.Track['url'], duration?: LX.Player.Track['duration']): LX.Player.Track[] => {
  const mInfo = formatMusicInfo(musicInfo)
  const track = [] as LX.Player.Track[]
  const isShowNotificationImage = settingState.setting['player.isShowNotificationImage']
  const album = mInfo.album || undefined
  const artwork = isShowNotificationImage && mInfo.pic && httpRxp.test(mInfo.pic) ? mInfo.pic : undefined
  const lyric = getCurrentFullLyric(mInfo.id)
  if (url) {
    track.push({
      id: `${mInfo.id}__//${Math.random()}__//${url}`,
      url,
      title: mInfo.name || 'Unknow',
      artist: mInfo.singer || 'Unknow',
      album,
      artwork,
      userAgent: defaultUserAgent,
      // iOS 原生只认 headers，不认 userAgent：不带浏览器 UA 去请求音乐地址，
      // 各平台 CDN 会直接拒绝（403），歌一加进来就马上结束、显示“播放完毕”，
      // 点几首就几首来回闪。把 UA 放进 headers，iOS 的 AVPlayer 才会带着它去请求。
      headers: { 'User-Agent': defaultUserAgent },
      musicId: mInfo.id,
      lyric,
      // original: { ...musicInfo },
      duration,
    })
  }
  // iOS 有真歌就不加占位歌（参考 LX-Y 的做法）：占位歌会触发一整套问题——
  // 切到占位歌就误判成空歌显示“播放完毕”，删旧歌时下标错位把在播的歌也删掉，
  // setStop 跳下一条正好落在占位歌上又触发多余的自动下一首。iOS 只留真歌，
  // 播完靠 playback-queue-ended 事件自动下一首。安卓保持原样。
  if (!url || Platform.OS != 'ios') {
    track.push({
      id: `${mInfo.id}__//${Math.random()}__//default`,
      url: defaultUrl,
      title: mInfo.name || 'Unknow',
      artist: mInfo.singer || 'Unknow',
      album,
      artwork,
      musicId: mInfo.id,
      lyric,
      // original: { ...musicInfo },
      duration: 0,
    })
  }
  return track
  // console.log('buildTrack', musicInfo.name, url)
}
// const buildTrack = (musicInfo: LX.Player.PlayMusic, url: LX.Player.Track['url'], duration?: LX.Player.Track['duration']): LX.Player.Track => {
//   const mInfo = formatMusicInfo(musicInfo)
//   const isShowNotificationImage = settingState.setting['player.isShowNotificationImage']
//   const album = mInfo.album || undefined
//   const artwork = isShowNotificationImage && mInfo.pic && httpRxp.test(mInfo.pic) ? mInfo.pic : undefined
//   return url
//     ? {
//         id: `${mInfo.id}__//${Math.random()}__//${url}`,
//         url,
//         title: mInfo.name || 'Unknow',
//         artist: mInfo.singer || 'Unknow',
//         album,
//         artwork,
//         userAgent: defaultUserAgent,
//         musicId: `${mInfo.id}`,
//         original: { ...musicInfo },
//         duration,
//       }
//     : {
//         id: `${mInfo.id}__//${Math.random()}__//default`,
//         url: defaultUrl,
//         title: mInfo.name || 'Unknow',
//         artist: mInfo.singer || 'Unknow',
//         album,
//         artwork,
//         musicId: `${mInfo.id}`,
//         original: { ...musicInfo },
//         duration: 0,
//       }
// }

export const isTempTrack = (trackId: string) => /\/\/default$/.test(trackId)


// 注意：一定直接读原生队列，不要读本地 list。
// 本地 list 和原生队列一旦错位（删歌时 splice 的位置对不上在播那首），
// 这里就会取到错的 id 甚至 undefined，service 那边 isEmpty() 判成空，
// 直接暂停并显示“播放完毕”，歌明明能播也被掐掉。
export const getCurrentTrackId = async() => {
  const currentTrackIndex = await TrackPlayer.getCurrentTrack()
  if (currentTrackIndex == null) return undefined
  const queue = await TrackPlayer.getQueue() as LX.Player.Track[]
  return queue[currentTrackIndex]?.id
}
export const getCurrentTrack = async() => {
  const currentTrackIndex = await TrackPlayer.getCurrentTrack()
  if (currentTrackIndex == null) return undefined
  const queue = await TrackPlayer.getQueue() as LX.Player.Track[]
  return queue[currentTrackIndex]
}

export const updateMetaData = async(musicInfo: LX.Player.MusicInfo, isPlay: boolean, force = false) => {
  if (!force && isPlay == state.isPlaying) {
    // 用准确秒数：包装层的 getDuration() 是“秒 / 1000”，
    // 之前 prevDuration 存的其实是 0.344 这种数，锁屏总时长永远是 0:00。
    const duration = await getNativeDurationSeconds()
    if (state.prevDuration != duration) {
      state.prevDuration = duration
      const trackInfo = await getCurrentTrack()
      if (trackInfo && musicInfo) {
        delayUpdateMusicInfo(musicInfo)
      }
    }
  } else {
    const [duration, trackInfo] = await Promise.all([getNativeDurationSeconds(), getCurrentTrack()])
    state.prevDuration = duration
    if (trackInfo && musicInfo) {
      delayUpdateMusicInfo(musicInfo)
    }
  }
}

export const initTrackInfo = async(musicInfo: LX.Player.PlayMusic, mInfo: LX.Player.MusicInfo) => {
  const tracks = buildTracks(musicInfo)
  await TrackPlayer.add(tracks).then(() => list.push(...tracks))
  const queue = await TrackPlayer.getQueue() as LX.Player.Track[]
  await TrackPlayer.skip(queue.findIndex(t => t.id == tracks[0].id))
  delayUpdateMusicInfo(mInfo)
}


const handlePlayMusic = async(musicInfo: LX.Player.PlayMusic, url: string, time: number) => {
// console.log(tracks, time)
  const tracks = buildTracks(musicInfo, url)
  const track = tracks[0]
  // await updateMusicInfo(track)
  const currentTrackIndex = await TrackPlayer.getCurrentTrack()
  await TrackPlayer.add(tracks).then(() => list.push(...tracks))
  const queue = await TrackPlayer.getQueue() as LX.Player.Track[]
  await TrackPlayer.skip(queue.findIndex(t => t.id == track.id))

  if (currentTrackIndex == null) {
    if (!isTempTrack(track.id as string)) {
      if (time) await TrackPlayer.seekTo(time)
      if (global.lx.restorePlayInfo) {
        await TrackPlayer.pause()
        // let startupAutoPlay = settingState.setting['player.startupAutoPlay']
        global.lx.restorePlayInfo = null

      // TODO startupAutoPlay
      // if (startupAutoPlay) store.dispatch(playerAction.playMusic())
      } else {
        await TrackPlayer.play()
      }
    }
  } else {
    await TrackPlayer.pause()
    if (!isTempTrack(track.id as string)) {
      await TrackPlayer.seekTo(time)
      await TrackPlayer.play()
    }
  }

  if (queue.length > 2) {
    // 删旧歌必须等它完成再走：之前用 void 丢出去不管，和切歌/播完事件抢同一个队列，
    // 下标一错位 iOS 原生层就会越界闪退。改成 await，并用最新队列重算下标，跳过当前在播的。
    try {
      const freshQueue = await TrackPlayer.getQueue() as LX.Player.Track[]
      const currentIndex = await TrackPlayer.getCurrentTrack()
      const removeCount = freshQueue.length - 2
      if (removeCount > 0) {
        const indexesToRemove = Array.from({ length: removeCount }, (_, i) => i)
          .filter(i => i !== currentIndex)
          // 必须从大到小删：原生 remove 是按顺序一个一个删的，删掉下标 0 后面
          // 的下标全往前挪一位，再删下标 1 删到的就是原来下标 2 那首。
          .sort((a, b) => b - a)
        if (indexesToRemove.length > 0) {
          await TrackPlayer.remove(indexesToRemove)
          // 删完直接用原生队列重建本地 list，不再按数量 splice：
          // 原生层会跳过在播的那首，实际删的位置和数量都和“前面 N 个”对不上，
          // 按数量 splice 一定会把 list 和队列错位，下次取歌就取到错的甚至取到空，
          // service 那边 isEmpty() 判成空，歌就显示“播放完毕”播不了。
          const newQueue = await TrackPlayer.getQueue() as LX.Player.Track[]
          list.length = 0
          list.push(...newQueue)
        }
      }
    } catch {}
  }
}
let playPromise = Promise.resolve()
let actionId = Math.random()
export const playMusic = (musicInfo: LX.Player.PlayMusic, url: string, time: number) => {
  const id = actionId = Math.random()
  void playPromise.finally(() => {
    if (id != actionId) return
    playPromise = handlePlayMusic(musicInfo, url, time)
  })
}

// let musicId = null
// let duration = 0
let prevArtwork: string | undefined
const updateMetaInfo = async(mInfo: LX.Player.MusicInfo) => {
  const isShowNotificationImage = settingState.setting['player.isShowNotificationImage']
  // const mInfo = formatMusicInfo(musicInfo)
  // console.log('+++++updateMusicPic+++++', track.artwork, track.duration)

  // if (track.musicId == musicId) {
  //   if (global.playInfo.musicInfo.img != null) artwork = global.playInfo.musicInfo.img
  //   if (track.duration != null) duration = global.playInfo.duration
  // } else {
  //   musicId = track.musicId
  //   artwork = global.playInfo.musicInfo.img
  //   duration = global.playInfo.duration || 0
  // }
  // console.log('+++++updateMetaInfo+++++', mInfo.name)
  await resolvePlayingState()
  let artwork = isShowNotificationImage ? mInfo.pic ?? prevArtwork : undefined
  if (mInfo.pic) prevArtwork = mInfo.pic
  let title: string
  let artist: string
  if (playerState.lastLyric == null) {
    title = mInfo.name ?? 'Unknow'
    artist = mInfo.singer ?? 'Unknow'
  } else {
    title = playerState.lastLyric
    artist = `${mInfo.name}${mInfo.singer ? ` - ${mInfo.singer}` : ''}`
  }
  // 总时长和当前进度必须用“准确秒数”，否则锁屏/灵动岛永远是 0:00 / -0:00：
  // ① 包装层的 getDuration() 会把原生秒数再除以 1000，之前 prevDuration 存的
  //    其实是 0.344 这种数（344 秒的歌），总时长就显示 0:00；
  // ② metadata 里从来没给过 elapsedTime，锁屏不知道当前播到哪；
  // ③ 原生那边没人写播放速率（autoUpdateMetadata 关了，Metadata.update 也不管速率），
  //    iOS 是靠 elapsedTime + 速率 + 写入时间戳自己往前推进度的，速率缺失就按 0 处理，
  //    进度就冻住了。速率由 Podfile 补丁在原生层用 playing 参数写（见 ios/Podfile）。
  // 注意：iOS 原生 updateNowPlayingMetadata 现在收 2 个参数（metadata, playing），
  // 第 2 个 playing 由 Podfile 补丁接进桥声明，JS 包装层本来就会传，不用改。
  // iOS 上按 LX-Y/skyhc 的格式：标题永远是歌名，当前歌词放 artist，
  // album 置空；否则灵动岛/锁屏会把歌词行当歌名、或显示成上一首。
  // 再按 [0, 160, 420, 900, 2000, 4000]ms 错峰重发一次，防止切歌瞬间原生用旧轨道
  // 信息把这次更新盖掉（仍是同一首才重发，切走就不发了）。
  // 2s/4s 两次是为冷启动首播：Now Playing 会话还没建立时状态写早了系统不认，
  // 灵动岛/锁屏停在三角（2027-01-02 真机规律：杀 App 重开首播必现、
  // 切 App 重进触发重写就好），等会话建好后补写一次。
  // prevDuration 没值时（切歌瞬间、刚启动）直接读一次原生，拿到就存回去。
  // 【2026-12-09 审查修复】拼 metadata 的逻辑抽成一个函数：160/420/900ms
  // 的延迟重发每次都要现拼一份，不能复用第一次那份——第一次的 elapsedTime
  // 到 900ms 时已经旧了 0.9 秒，重发会把锁屏进度拉回去；现拼还会带上最新
  // 的歌词行，不会把刚更新的歌词盖回旧行。只拼 elapsedTime 不够：重写字典
  // 会重置 iOS 的时间戳，旧 elapsedTime 照样让进度回跳。
  const buildNowPlayingMetadata = async() => {
    let duration = state.prevDuration
    if (!(duration > 0)) {
      duration = await getNativeDurationSeconds()
      if (duration > 0) state.prevDuration = duration
    }
    const elapsedTime = await getNativePositionSeconds()
    return Platform.OS == 'ios'
      ? {
          title: mInfo.name ?? 'Unknow',
          artist: playerState.lastLyric ?? mInfo.singer ?? '',
          album: '',
          artwork,
          duration,
          elapsedTime,
          lyric: getCurrentFullLyric(mInfo.id),
        }
      : {
          title,
          artist,
          album: mInfo.album ?? undefined,
          artwork,
          duration,
          lyric: getCurrentFullLyric(mInfo.id),
        }
  }
  await TrackPlayer.updateNowPlayingMetadata(await buildNowPlayingMetadata(), await resolvePlayingState())
  if (Platform.OS == 'ios') {
    const musicId = mInfo.id
    for (const delay of [160, 420, 900, 2000, 4000]) {
      setTimeout(() => {
        if (playerState.musicInfo.id == musicId) {
          void buildNowPlayingMetadata().then(async(metadata) => {
            if (playerState.musicInfo.id == musicId) {
              void TrackPlayer.updateNowPlayingMetadata(metadata, await resolvePlayingState())
            }
          })
        }
      }, delay)
    }
  }
}


// 解决快速切歌导致的通知栏歌曲信息与当前播放歌曲对不上的问题
const debounceUpdateMetaInfoTools = {
  updateMetaPromise: Promise.resolve(),
  musicInfo: null as LX.Player.MusicInfo | null,
  debounce(fn: (musicInfo: LX.Player.MusicInfo) => void | Promise<void>) {
    // let delayTimer = null
    let isDelayRun = false
    let timer: number | null = null
    let _musicInfo: LX.Player.MusicInfo | null = null
    return (musicInfo: LX.Player.MusicInfo) => {
      // console.log('debounceUpdateMetaInfoTools', musicInfo)
      if (timer) {
        BackgroundTimer.clearTimeout(timer)
        timer = null
      }
      // if (delayTimer) {
      //   BackgroundTimer.clearTimeout(delayTimer)
      //   delayTimer = null
      // }
      if (isDelayRun) {
        _musicInfo = musicInfo
        timer = BackgroundTimer.setTimeout(() => {
          timer = null
          let musicInfo = _musicInfo
          _musicInfo = null
          if (!musicInfo) return
          // isDelayRun = false
          void fn(musicInfo)
        }, 500)
      } else {
        isDelayRun = true
        void fn(musicInfo)
        BackgroundTimer.setTimeout(() => {
          // delayTimer = null
          isDelayRun = false
        }, 500)
      }
    }
  },
  init() {
    return this.debounce(async(musicInfo: LX.Player.MusicInfo) => {
      this.musicInfo = musicInfo
      return this.updateMetaPromise.then(() => {
        // console.log('run')
        if (this.musicInfo?.id === musicInfo.id) {
          this.updateMetaPromise = updateMetaInfo(musicInfo)
        }
      })
    })
  },
}

export const delayUpdateMusicInfo = debounceUpdateMetaInfoTools.init()

// export const delayUpdateMusicInfo = ((fn, delay = 800) => {
//   let delayTimer = null
//   let isDelayRun = false
//   let timer = null
//   let _track = null
//   return track => {
//     _track = track
//     if (timer) {
//       BackgroundTimer.clearTimeout(timer)
//       timer = null
//     }
//     if (isDelayRun) {
//       if (delayTimer) {
//         BackgroundTimer.clearTimeout(delayTimer)
//         delayTimer = null
//       }
//       timer = BackgroundTimer.setTimeout(() => {
//         timer = null
//         let track = _track
//         _track = null
//         isDelayRun = false
//         fn(track)
//       }, delay)
//     } else {
//       isDelayRun = true
//       fn(track)
//       delayTimer = BackgroundTimer.setTimeout(() => {
//         delayTimer = null
//         isDelayRun = false
//       }, 500)
//     }
//   }
// })(track => {
//   console.log('+++++delayUpdateMusicPic+++++', track.artwork)
//   updateMetaInfo(track)
// })
