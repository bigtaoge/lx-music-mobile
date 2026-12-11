import { NativeModules, Platform } from 'react-native'
import { downloadFile, stopDownload, existsFile, mkdir, moveFile, stat, unlink, writeFile } from '@/utils/fs'
import { toMD5, toast } from '@/utils/tools'
import { sizeFormate } from '@/utils'
import { getMusicUrl, getLyricInfo } from '@/core/music'
import { getPlayQuality } from '@/core/music/utils'
import settingState from '@/store/setting/state'
import downloadState from '@/store/download/state'
import downloadActions, { getDownloadDir, buildFilePath, getDownloadLrcPath, saveDownloadTasks } from '@/store/download/action'

// 串行队列：一次只下一首
const taskQueue: LX.Download.ListItem[] = []
let isProcessing = false
let processingTaskId: string | null = null
let currentJobId: number | null = null
let currentTaskId: string | null = null
let lastProgressUpdate = 0


const getFileExtension = (quality: LX.Quality): LX.Download.FileExt => {
  switch (quality) {
    case '128k':
    case '192k':
    case '320k':
      return 'mp3'
    case 'ape':
      return 'ape'
    case 'wav':
      return 'wav'
    default:
      return 'flac'
  }
}

const getFileExtensionFromUrl = (url: string): LX.Download.FileExt | null => {
  const clean = url.split('?')[0].split('#')[0]
  const ext = clean.substring(clean.lastIndexOf('.') + 1).toLowerCase()
  // m4s 分段文件实际是 mp3 内容，按 LX-Y 的做法映射成 mp3
  if (ext == 'm4s') return 'mp3'
  if (ext == 'mp3' || ext == 'flac' || ext == 'wav' || ext == 'ape' || ext == 'm4a' || ext == 'aac') return ext
  return null
}

/** 文件名里不能出现的字符去掉，空白折叠 */
const filterFileName = (name: string) => {
  return name.replace(/[\\/:*?"<>|]/g, '').replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim()
}

const buildFileName = (musicInfo: LX.Music.MusicInfoOnline) => {
  const name = filterFileName(
    // 一次替换两个占位词：函数返回值按原样用，歌名里的 $& 不会被当成替换语法；
    // 也不会把歌名里自带的“歌手”（如《我是歌手》）再替一遍
    settingState.setting['download.fileName']
      .replace(/歌名|歌手/g, match => match == '歌名' ? musicInfo.name : musicInfo.singer),
  )
  return name || filterFileName(musicInfo.name) || musicInfo.name
}

/**
 * 名字相同但音质/来源不同的歌会撞到同一个文件路径：已有别的任务占了这个路径，
 * 或磁盘上已有同名文件时，加音质后缀再试，直到找到空位。默认不加后缀，文件名保持“歌名 - 歌手”。
 */
const resolveFileName = async(baseName: string, ext: LX.Download.FileExt, quality: LX.Quality, selfId: string): Promise<string> => {
  let candidate = baseName
  let n = 0
  while (true) {
    const path = buildFilePath(candidate, ext)
    const claimed = downloadState.tasks.some(task => task.id != selfId && task.metadata.filePath == path)
    if (!claimed && !(await existsFile(path))) return candidate
    n++
    candidate = n == 1 ? `${baseName} [${quality}]` : `${baseName} [${quality}] (${n})`
  }
}

const formatSpeed = (bytesPerSec: number) => {
  if (!bytesPerSec || bytesPerSec <= 0) return ''
  return `${sizeFormate(bytesPerSec)}/s`
}

/** 把歌词、翻译、罗马音拼成一份 .lrc 文本（没有逐时间戳合并，最小版够用） */
const mergeLyrics = (lyricInfo: LX.Player.LyricInfo) => {
  return [lyricInfo.lyric, lyricInfo.tlyric, lyricInfo.rlyric].filter(text => text).join('\n')
}

/** 下载目录排除 iCloud 备份（iOS），失败也不影响下载 */
const setExcludedFromBackup = async(path: string) => {
  if (Platform.OS != 'ios') return
  try {
    const module = NativeModules.FileSystemModule as { setExcludedFromBackup?: (path: string) => Promise<unknown> } | undefined
    if (module?.setExcludedFromBackup) await module.setExcludedFromBackup(path)
  } catch (e) {}
}


const addTaskInternal = async(musicInfo: LX.Music.MusicInfo, quality?: LX.Quality) => {
  // 本地歌曲没有在线音源，无法下载（菜单里已置灰，这里是兜底）
  if (musicInfo.source == 'local') return
  if (!settingState.setting['download.enable']) {
    toast(global.i18n.t('download_disabled_tip'))
    return
  }
  const targetQuality = quality ?? getPlayQuality(settingState.setting['player.playQuality'], musicInfo)
  const ext = getFileExtension(targetQuality)
  const id = toMD5(`${musicInfo.id}-${targetQuality}`)
  const existing = downloadState.tasks.find(task => task.id == id)
  if (existing) {
    if (existing.status == 'completed') {
      // 文件已被删掉（比如在文件 App 里手动删了）：清掉旧任务，重新下载，不用先去管理页删任务
      if (!(await existsFile(existing.metadata.filePath))) {
        downloadActions.removeTask(id)
      } else {
        toast(global.i18n.t('download_already_downloaded'))
        return
      }
    } else {
      toast(global.i18n.t('download_task_exists'))
      return
    }
  }
  const fileName = await resolveFileName(buildFileName(musicInfo), ext, targetQuality, id)
  const filePath = buildFilePath(fileName, ext)
  const task: LX.Download.ListItem = {
    id,
    isComplate: false,
    status: 'waiting',
    statusText: '',
    downloaded: 0,
    total: 0,
    progress: 0,
    speed: '',
    metadata: {
      musicInfo,
      url: null,
      quality: targetQuality,
      ext,
      fileName,
      filePath,
    },
  }
  downloadActions.addTask(task)
  taskQueue.push(task)
  toast(global.i18n.t('download_added'))
  void processQueue()
}

/**
 * addTask 串行执行：检查任务在不在和放入列表之间隔着 await resolveFileName，
 * 快速连点两次会都通过检查、插进两个同 id 的任务（或两首同名歌撞到同一个文件名）。
 * 排队后一次只跑一个，检查到放入一气呵成；某次出错也不会堵住后面的调用。
 * 调用方仍用 void addTask(...)，行为和以前一样。
 */
let addTaskChain: Promise<void> = Promise.resolve()
export const addTask = (musicInfo: LX.Music.MusicInfo, quality?: LX.Quality): Promise<void> => {
  const run = addTaskChain.then(() => addTaskInternal(musicInfo, quality))
  addTaskChain = run.then(() => {}, () => {})
  return run
}

/** 删除任务：下载中的先停掉；已完成的文件、未完成的临时文件都一起删掉 */
export const removeTask = async(id: string) => {
  const task = downloadState.tasks.find(task => task.id == id)
  if (!task) return
  if (currentTaskId == id && currentJobId != null) {
    stopDownload(currentJobId)
    currentJobId = null
    currentTaskId = null
  }
  const queueIndex = taskQueue.findIndex(task => task.id == id)
  if (queueIndex >= 0) taskQueue.splice(queueIndex, 1)
  downloadActions.removeTask(id)
  // 正在下载的任务被取消时，in-flight 的 startDownload 会走到 catch，
  // 任务已不在 store 里，不会再被标成 error；队列由那次 finally 继续推进
  try {
    if (await existsFile(task.metadata.filePath)) await unlink(task.metadata.filePath)
  } catch (e) {}
  try {
    const tmpPath = `${task.metadata.filePath}.download`
    if (await existsFile(tmpPath)) await unlink(tmpPath)
  } catch (e) {}
}

export const retryTask = async(id: string) => {
  const task = downloadState.tasks.find(task => task.id == id)
  if (!task || task.status != 'error') return
  const { musicInfo, quality } = task.metadata
  await removeTask(id)
  setTimeout(() => {
    void addTask(musicInfo, quality)
  }, 200)
}


const processQueue = async() => {
  if (isProcessing) return
  const task = taskQueue[0]
  if (!task) return
  isProcessing = true
  processingTaskId = task.id
  try {
    await startDownload(task)
  } catch (e) {
    // startDownload 内部已处理失败状态，这里只保证队列继续
  } finally {
    const queueIndex = taskQueue.findIndex(t => t.id == task.id)
    if (queueIndex >= 0) taskQueue.splice(queueIndex, 1)
    if (processingTaskId == task.id) {
      isProcessing = false
      processingTaskId = null
    }
    void processQueue()
  }
}

const startDownload = async(task: LX.Download.ListItem) => {
  downloadActions.updateTask(task.id, { status: 'run', statusText: '', speed: '' })
  try {
    const url = await getMusicUrl({ musicInfo: task.metadata.musicInfo, quality: task.metadata.quality, isRefresh: true })
    // 取链接期间任务可能已被取消（删任务）：任务不在了就直接退出，不下载、不留文件
    if (!downloadState.tasks.some(t => t.id == task.id)) return
    // 按真实链接的扩展名校正（接受 mp3/flac/wav/ape/m4a/aac 这六种，其余保持按音质推断的扩展名）
    let fileName = task.metadata.fileName
    let ext = task.metadata.ext
    let filePath = task.metadata.filePath
    const urlExt = getFileExtensionFromUrl(url)
    if (urlExt && urlExt != ext) {
      ext = urlExt
      // 扩展名变了路径也变了：再查一次有没有撞上别的任务或已有文件
      fileName = await resolveFileName(fileName, ext, task.metadata.quality, task.id)
      filePath = buildFilePath(fileName, ext)
    }
    downloadActions.updateTask(task.id, { metadata: { ...task.metadata, url, ext, fileName, filePath } })

    const dir = getDownloadDir()
    await mkdir(dir)
    await setExcludedFromBackup(dir)

    const tmpPath = `${filePath}.download`
    let lastBytes = 0
    let lastTime = Date.now()
    const { jobId, promise } = downloadFile(url, tmpPath, {
      progress: (res) => {
        const now = Date.now()
        const bytesWritten = res.bytesWritten
        const total = res.contentLength > 0 ? res.contentLength : 0
        const elapsed = (now - lastTime) / 1000
        const speed = elapsed > 0 ? (bytesWritten - lastBytes) / elapsed : 0
        lastBytes = bytesWritten
        lastTime = now
        // 节流：进度变化 >= 1% 或超过 500ms 才更新一次，避免每秒几十次刷新列表
        if ((total > 0 && bytesWritten == total) || now - lastProgressUpdate >= 500 || (total > 0 && (bytesWritten / total) - task.progress >= 0.01)) {
          lastProgressUpdate = now
          downloadActions.updateTask(task.id, {
            downloaded: bytesWritten,
            total,
            progress: total > 0 ? bytesWritten / total : 0,
            speed: formatSpeed(speed),
          })
        }
      },
    })
    currentJobId = jobId
    currentTaskId = task.id
    await promise
    currentJobId = null
    currentTaskId = null

    await moveFile(tmpPath, filePath)
    // 磁盘为准：下得太快、进度回调还没上报就完成了，task.total/downloaded 还是 0；
    // 直接读文件真实大小，读不到再回落到进度回调记的值
    let total = task.total > 0 ? task.total : task.downloaded
    try {
      const fileStat = await stat(filePath)
      if (fileStat.size > 0) total = fileStat.size
    } catch (e) {}
    downloadActions.updateTask(task.id, {
      status: 'completed',
      isComplate: true,
      progress: 1,
      downloaded: total,
      total,
      speed: '',
    })
    // 完成状态立刻存一次，不等 1 秒节流：下完马上切后台也丢不了
    void saveDownloadTasks(downloadState.tasks)

    // 下载歌词文件（同名 .lrc），写失败不影响下载结果
    if (settingState.setting['download.writeLyric']) {
      try {
        const lyricInfo = await getLyricInfo({ musicInfo: task.metadata.musicInfo, isRefresh: false })
        const merged = mergeLyrics(lyricInfo)
        if (merged) await writeFile(getDownloadLrcPath(task), merged)
      } catch (e) {}
    }
    toast(global.i18n.t('download_completed'))
  } catch (error: any) {
    currentJobId = null
    currentTaskId = null
    // 任务已被删掉（用户在下载管理里取消/删除）就不再标失败
    if (!downloadState.tasks.some(t => t.id == task.id)) return
    downloadActions.updateTask(task.id, {
      status: 'error',
      statusText: error?.message ? String(error.message) : global.i18n.t('download_failed'),
      speed: '',
    })
    toast(global.i18n.t('download_failed'))
  }
}
