import state from './state'
import { storageDataPrefix } from '@/config/constant'
import { getData, saveData } from '@/plugins/storage'
import { throttle } from '@/utils/common'
import { existsFile, readFile, stat, privateStorageDirectoryPath } from '@/utils/fs'

/** 下载目录固定在沙盒 Documents/本地（文件 App 里显示为“洛雪音乐/本地”），v1 不提供自定义路径 */
export const DOWNLOAD_DIR_NAME = '本地'
export const getDownloadDir = () => `${privateStorageDirectoryPath}/${DOWNLOAD_DIR_NAME}`

/** 用文件名 + 扩展名拼出当前沙盒下的完整路径（任务里只存文件名，路径每次现拼） */
export const buildFilePath = (fileName: string, ext: LX.Download.FileExt) => `${getDownloadDir()}/${fileName}.${ext}`

/**
 * 本地文件路径转 file:// 播放链接：按 / 逐段编码，文件名里的 #、% 才不会被当成片段或转义符
 *（RN 的 RCTConvert 拿到 file:// 会原样解析不编码：# 后面会被当成片段截掉、% 跟两位十六进制会被误解码；
 * 中文和 [ ] 没问题，但一起编码也不影响）。只转返回给播放器的链接，不动存的路径和文件操作。
 */
export const toFileUrl = (filePath: string): string => {
  return 'file://' + filePath.split('/').map(segment => encodeURIComponent(segment)).join('/')
}


/**
 * 从本地存储读取下载任务（启动时调用）。
 * 上次未完成的任务（下载中 / 等待中）统一标为失败，可在下载管理里重试；
 * 最小版没有“暂停”状态，不恢复成暂停。
 */
export const getDownloadTasks = async(): Promise<LX.Download.ListItem[]> => {
  const tasks = await getData<LX.Download.ListItem[]>(storageDataPrefix.downloadTasks) ?? []
  for (const task of tasks) {
    // 旧版任务存的是绝对路径：用文件名 + 扩展名按当前沙盒重拼，容器路径变了也能自动恢复
    if (task.metadata.fileName && task.metadata.ext) task.metadata.filePath = buildFilePath(task.metadata.fileName, task.metadata.ext)
    // 已完成但大小是 0 的旧任务（下得太快、进度没上报就存了 0）：读磁盘真实大小补上，
    // 不用重新下载；文件没了就留 0、不改状态
    if (task.status == 'completed' && !(task.total > 0)) {
      try {
        const fileStat = await stat(task.metadata.filePath)
        if (fileStat.size > 0) {
          task.total = fileStat.size
          task.downloaded = fileStat.size
          task.progress = 1
        }
      } catch (e) {}
    }
    if (task.status == 'run' || task.status == 'waiting') {
      task.status = 'error'
      task.statusText = ''
      task.speed = ''
    }
  }
  return tasks
}

export const saveDownloadTasks = async(tasks: LX.Download.ListItem[]) => {
  await saveData(storageDataPrefix.downloadTasks, tasks)
}

/** 按歌曲 id 找已完成的下载任务（任意音质都算已下载） */
export const getDownloadedTask = (musicInfo: LX.Music.MusicInfo): LX.Download.ListItem | undefined => {
  return state.tasks.find(task => task.status == 'completed' && task.metadata.musicInfo.id == musicInfo.id)
}

/** 下载任务对应的同名 .lrc 文件路径 */
export const getDownloadLrcPath = (task: LX.Download.ListItem): string => {
  return task.metadata.filePath.replace(/\.[^.]+$/, '') + '.lrc'
}

/** 读取已下载歌曲的同名 .lrc 文件（离线歌词用），没有返回 null */
export const readDownloadedLyric = async(musicInfo: LX.Music.MusicInfo): Promise<string | null> => {
  const task = getDownloadedTask(musicInfo)
  if (!task) return null
  const lrcPath = getDownloadLrcPath(task)
  if (!await existsFile(lrcPath)) return null
  try {
    return await readFile(lrcPath)
  } catch (e) {
    return null
  }
}

// 进度更新很频繁，保存节流到 1 秒一次，避免反复写存储
const throttledSave = throttle(() => {
  void saveDownloadTasks(state.tasks)
}, 1000)

const emit = () => {
  global.state_event.downloadTasksUpdated([...state.tasks])
}

export default {
  setTasks(tasks: LX.Download.ListItem[]) {
    state.tasks = tasks
    emit()
    void saveDownloadTasks(state.tasks)
  },
  addTask(task: LX.Download.ListItem) {
    state.tasks.push(task)
    emit()
    void saveDownloadTasks(state.tasks)
  },
  updateTask(id: string, patch: Partial<LX.Download.ListItem>) {
    const task = state.tasks.find(task => task.id == id)
    if (!task) return
    Object.assign(task, patch)
    emit()
    throttledSave()
  },
  removeTask(id: string) {
    const index = state.tasks.findIndex(task => task.id == id)
    if (index < 0) return
    state.tasks.splice(index, 1)
    emit()
    void saveDownloadTasks(state.tasks)
  },
}
