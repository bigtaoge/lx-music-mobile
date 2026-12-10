import { memo, useMemo } from 'react'

import { StyleSheet, View } from 'react-native'

import Section from '../../components/Section'
import CheckBoxItem from '../../components/CheckBoxItem'
import SubTitle from '../../components/SubTitle'
import CheckBox from '@/components/common/CheckBox'
import Text from '@/components/common/Text'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { updateSetting } from '@/core/common'

const setFileNameFormat = (format: LX.AppSetting['download.fileName']) => {
  updateSetting({ 'download.fileName': format })
}

const useFileNameActive = (id: LX.AppSetting['download.fileName']) => {
  const fileName = useSettingValue('download.fileName')
  return useMemo(() => fileName == id, [fileName, id])
}

const FileNameItem = ({ id, name }: {
  id: LX.AppSetting['download.fileName']
  name: string
}) => {
  const isActive = useFileNameActive(id)
  return <CheckBox marginRight={8} check={isActive} label={name} onChange={() => { setFileNameFormat(id) }} need />
}

/** 只读展示行：左标签、右灰色值 */
const DisplayRow = ({ label, value }: {
  label: string
  value: string
}) => {
  const theme = useTheme()
  return (
    <View style={styles.displayRow}>
      <Text size={15}>{label}</Text>
      <Text size={14} color={theme['c-350']} numberOfLines={1} style={styles.displayValue}>{value}</Text>
    </View>
  )
}

export default memo(() => {
  const t = useI18n()
  const enable = useSettingValue('download.enable')
  const writeLyric = useSettingValue('download.writeLyric')

  return (
    <Section title={t('setting_download')}>
      <CheckBoxItem
        label={t('setting_download_enable')}
        check={enable}
        onChange={(check) => { updateSetting({ 'download.enable': check }) }}
      />
      <DisplayRow label={t('setting_download_path')} value={t('setting_download_path_value')} />
      <DisplayRow label={t('setting_download_quality')} value={t('setting_download_quality_follow')} />
      <SubTitle title={t('setting_download_filename_label')}>
        <View style={styles.list}>
          <FileNameItem id="歌名 - 歌手" name={t('setting_download_filename_format_1')} />
          <FileNameItem id="歌手 - 歌名" name={t('setting_download_filename_format_2')} />
          <FileNameItem id="歌名" name={t('setting_download_filename_format_3')} />
        </View>
      </SubTitle>
      <CheckBoxItem
        label={t('setting_download_write_lyric')}
        check={writeLyric}
        disabled={!enable}
        onChange={(check) => { updateSetting({ 'download.writeLyric': check }) }}
      />
    </Section>
  )
})


const styles = StyleSheet.create({
  list: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  displayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: 25,
    paddingRight: 15,
    paddingTop: 8,
    paddingBottom: 8,
  },
  displayValue: {
    flex: 1,
    textAlign: 'right',
    marginLeft: 12,
  },
})
