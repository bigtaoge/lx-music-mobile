import state from './state'
import { storageDataPrefix } from '@/config/constant'
import { getData, saveData } from '@/plugins/storage'
import { throttle } from '@/utils/common'
import { existsFile, readFile } from '@/utils/fs'


/**
 * 从本地存储读取下载任务（启动时调用）。
 * 上次未完成的任务（下载中 / 等待中）统一标为失败，可在下载管理里重试；
 * 最小版没有“暂停”状态，不恢复成暂停。
 */
export const getDownloadTasks = async(): Promise<LX.Download.ListItem[]> => {
  const tasks = await getData<LX.Download.ListItem[]>(storageDataPrefix.downloadTasks) ?? []
  for (const task of tasks) {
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
