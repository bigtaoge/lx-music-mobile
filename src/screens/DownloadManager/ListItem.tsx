import { memo } from 'react'
import { TouchableOpacity, View } from 'react-native'

import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import { createStyle } from '@/utils/tools'
import { sizeFormate } from '@/utils'
import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import Image from '@/components/common/Image'

interface Props {
  task: LX.Download.ListItem
  onPlay: () => void
  onRetry: () => void
  onRemove: () => void
}

export default memo(({ task, onPlay, onRetry, onRemove }: Props) => {
  const t = useI18n()
  const theme = useTheme()
  const musicInfo = task.metadata.musicInfo

  const statusText = task.status == 'run'
    ? `${sizeFormate(task.downloaded)} / ${task.total > 0 ? sizeFormate(task.total) : '--'}${task.speed ? ` · ${task.speed}` : ''}`
    : task.status == 'waiting'
      ? t('download_status_waiting')
      : task.status == 'completed'
        ? `${t('download_status_completed')} · ${task.total > 0 ? sizeFormate(task.total) : ''}`
        : task.statusText || t('download_status_error')

  return (
    <TouchableOpacity
      style={styles.container}
      activeOpacity={task.status == 'completed' ? 0.6 : 1}
      onPress={task.status == 'completed' ? onPlay : undefined}
    >
      <Image url={musicInfo.meta.picUrl} style={styles.pic} />
      <View style={styles.info}>
        <Text numberOfLines={1} size={15}>{musicInfo.name}</Text>
        <Text numberOfLines={1} size={13} color={theme['c-350']}>{musicInfo.singer} · {task.metadata.quality.toUpperCase()}</Text>
        <Text numberOfLines={1} size={12} color={theme['c-350']}>{statusText}</Text>
        {
          task.status == 'run' || task.status == 'waiting'
            ? <View style={styles.progressTrack}>
                <View style={{ ...styles.progressFill, width: `${Math.round(task.progress * 100)}%`, backgroundColor: theme['c-primary'] }} />
              </View>
            : null
        }
      </View>
      {
        task.status == 'completed'
          ? <TouchableOpacity style={styles.actionBtn} onPress={onPlay}>
              <Icon name="play-outline" size={20} color={theme['c-font-label']} />
            </TouchableOpacity>
          : null
      }
      {
        task.status == 'error'
          ? <TouchableOpacity style={styles.actionBtn} onPress={onRetry}>
              <Icon name="available_updates" size={20} color={theme['c-font-label']} />
            </TouchableOpacity>
          : null
      }
      <TouchableOpacity style={styles.actionBtn} onPress={onRemove}>
        <Icon name="close" size={18} color={theme['c-font-label']} />
      </TouchableOpacity>
    </TouchableOpacity>
  )
})


const styles = createStyle({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 15,
    paddingRight: 10,
    paddingTop: 10,
    paddingBottom: 10,
  },
  pic: {
    width: 48,
    height: 48,
    borderRadius: 4,
  },
  info: {
    flex: 1,
    marginLeft: 10,
    gap: 2,
  },
  progressTrack: {
    height: 3,
    borderRadius: 2,
    marginTop: 4,
    backgroundColor: 'rgba(128, 128, 128, 0.3)',
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 2,
  },
  actionBtn: {
    width: 36,
    height: 48,
    justifyContent: 'center',
    alignItems: 'center',
  },
})
