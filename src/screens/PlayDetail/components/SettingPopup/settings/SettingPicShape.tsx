import { useMemo } from 'react'

import { View } from 'react-native'
import Text from '@/components/common/Text'
import { useSettingValue } from '@/store/setting/hook'
import { updateSetting } from '@/core/common'
import { useI18n } from '@/lang'
import styles from './style'
import CheckBox from '@/components/common/CheckBox'

type Shape_Type = LX.AppSetting['playDetail.style.picShape']

const SHAPE_LIST = [
  'square',
  'circle',
] as const

const useActive = (id: Shape_Type) => {
  const x = useSettingValue('playDetail.style.picShape')
  const isActive = useMemo(() => x == id, [x, id])
  return isActive
}

const Item = ({ id, name, change }: {
  id: Shape_Type
  name: string
  change: (id: Shape_Type) => void
}) => {
  const isActive = useActive(id)
  return <CheckBox marginBottom={3} check={isActive} label={name} onChange={() => { change(id) }} need />
}

export default () => {
  const t = useI18n()
  const list = useMemo(() => {
    return SHAPE_LIST.map(id => ({ id, name: t(`play_detail_setting_pic_shape_${id}`) }))
  }, [t])

  const setShape = (id: Shape_Type) => {
    updateSetting({ 'playDetail.style.picShape': id })
  }

  return (
    <View style={styles.container}>
      <Text>{t('play_detail_setting_pic_shape')}</Text>
      <View style={styles.content}>
        <View style={styles.list}>
          {
            list.map(({ id, name }) => <Item name={name} id={id} key={id} change={setShape} />)
          }
        </View>
      </View>
    </View>
  )
}
