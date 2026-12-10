import playerState from '@/store/player/state'
import { addTask } from '@/core/download'
import Btn from './Btn'

export default () => {
  const handleDownload = () => {
    const musicInfo = playerState.playMusicInfo.musicInfo
    if (!musicInfo) return
    const info = 'progress' in musicInfo ? musicInfo.metadata.musicInfo : musicInfo
    if (!info || info.source == 'local') return
    void addTask(info)
  }

  return <Btn icon="download-2" onPress={handleDownload} />
}
