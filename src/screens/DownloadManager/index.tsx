import { memo, useEffect } from 'react'
import { FlatList, View } from 'react-native'

import { COMPONENT_IDS } from '@/config/constant'
import { setComponentId } from '@/core/common'
import PageContent from '@/components/PageContent'
import { useDownloadTasks } from '@/store/download/hook'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import Text from '@/components/common/Text'
import Header from './Header'
import ListItem from './ListItem'
import { handlePlay } from '@/components/OnlineList/listAction'
import { removeTask, retryTask } from '@/core/download'

export default memo(({ componentId }: { componentId: string }) => {
  const t = useI18n()
  const theme = useTheme()
  const tasks = useDownloadTasks()

  useEffect(() => {
    setComponentId(COMPONENT_IDS.downloadManager, componentId)
  }, [componentId])

  return (
    <PageContent>
      <Header />
      <View style={{ alignItems: 'center', paddingVertical: 6 }}>
        <Text size={13} color={theme['c-350']}>{t('download_foreground_tip')}</Text>
      </View>
      {
        tasks.length == 0
          ? <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
              <Text color={theme['c-350']}>{t('download_manager_empty')}</Text>
            </View>
          : <FlatList
              data={tasks}
              keyExtractor={item => item.id}
              renderItem={({ item }) => (
                <ListItem
                  task={item}
                  onPlay={() => { handlePlay(item.metadata.musicInfo) }}
                  onRetry={() => { void retryTask(item.id) }}
                  onRemove={() => { void removeTask(item.id) }}
                />
              )}
            />
      }
    </PageContent>
  )
})
