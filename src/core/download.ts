import { NativeModules, Platform } from 'react-native'
import { downloadFile, stopDownload, existsFile, mkdir, moveFile, unlink, writeFile, privateStorageDirectoryPath } from '@/utils/fs'
import { toMD5, toast } from '@/utils/tools'
import { sizeFormate } from '@/utils'
import { getMusicUrl, getLyricInfo } from '@/core/music'
import { getPlayQuality } from '@/core/music/utils'
import settingState from '@/store/setting/state'
import downloadState from '@/store/download/state'
import downloadActions, { getDownloadLrcPath } from '@/store/download/action'


/** 下载目录固定在沙盒 Documents/本地（文件 App 里显示为“洛雪音乐/本地”），v1 不提供自定义路径 */
export const DOWNLOAD_DIR_NAME = '本地'
export const getDownloadDir = () => `${privateStorageDirectoryPath}/${DOWNLOAD_DIR_NAME}`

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
  if (ext == 'mp3' || ext == 'flac' || ext == 'wav' || ext == 'ape') return ext
  return null
}

/** 文件名里不能出现的字符去掉，空白折叠 */
const filterFileName = (name: string) => {
  return name.replace(/[\\/:*?"<>|]/g, '').replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim()
}

const buildFileName = (musicInfo: LX.Music.MusicInfoOnline) => {
  const name = filterFileName(
    settingState.setting['download.fileName']
      .replace('歌名', musicInfo.name)
      .replace('歌手', musicInfo.singer),
  )
  return name || filterFileName(musicInfo.name) || musicInfo.name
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


export const addTask = async(musicInfo: LX.Music.MusicInfo, quality?: LX.Quality) => {
  // 本地歌曲没有在线音源，无法下载（菜单里已置灰，这里是兜底）
  if (musicInfo.source == 'local') return
  if (!settingState.setting['download.enable']) {
    toast(global.i18n.t('download_disabled_tip'))
    return
  }
  const targetQuality = quality ?? getPlayQuality(settingState.setting['player.playQuality'], musicInfo)
  const ext = getFileExtension(targetQuality)
  const fileName = buildFileName(musicInfo)
  const filePath = `${getDownloadDir()}/${fileName}.${ext}`
  const id = toMD5(`${musicInfo.id}-${targetQuality}`)
  const existing = downloadState.tasks.find(task => task.id == id)
  if (existing) {
    if (existing.status == 'completed') toast(global.i18n.t('download_already_downloaded'))
    else toast(global.i18n.t('download_task_exists'))
    return
  }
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
    // 按真实链接的扩展名校正（只接受 mp3/flac/wav/ape 这四种，其余保持按音质推断的扩展名）
    let fileName = task.metadata.fileName
    let ext = task.metadata.ext
    let filePath = task.metadata.filePath
    const urlExt = getFileExtensionFromUrl(url)
    if (urlExt && urlExt != ext) {
      ext = urlExt
      filePath = `${getDownloadDir()}/${fileName}.${ext}`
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
    const total = task.total > 0 ? task.total : task.downloaded
    downloadActions.updateTask(task.id, {
      status: 'completed',
      isComplate: true,
      progress: 1,
      downloaded: total,
      total,
      speed: '',
    })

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
