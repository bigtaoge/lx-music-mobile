import { memo, useMemo } from 'react'
import { View } from 'react-native'
import { useLrcSet, useLrcPlay } from '@/plugins/lyric'
import { useTheme } from '@/store/theme/hook'
import { AnimatedColorText } from '@/components/common/Text'
import { createStyle } from '@/utils/tools'

// 播放页封面下的三行歌词：上一行 / 当前行 / 下一行，当前行高亮。
// 数据直接复用歌词页那套 hook（useLrcSet 全量行 + useLrcPlay 当前行），不用另起订阅。
// 没歌词时也占着同样的高度，封面不会上下跳。

const FONT_SIZE = 16
const ACTIVE_FONT_SIZE = 18
const LINE_HEIGHT = 23
const ACTIVE_LINE_HEIGHT = 26

export default memo(() => {
  const lines = useLrcSet()
  const { line } = useLrcPlay()
  const theme = useTheme()

  const showLines = useMemo(() => {
    if (!lines.length || line < 0 || line >= lines.length) return []
    const result: { text: string, active: boolean }[] = []
    for (const i of [line - 1, line, line + 1]) {
      if (i < 0 || i >= lines.length) continue
      result.push({ text: lines[i].text, active: i == line })
    }
    return result
  }, [lines, line])

  return (
    <View style={styles.container}>
      {showLines.map((item, index) => (
        <AnimatedColorText
          key={index}
          style={{
            ...styles.lineText,
            lineHeight: item.active ? ACTIVE_LINE_HEIGHT : LINE_HEIGHT,
            fontWeight: item.active ? '600' : '400',
          }}
          textBreakStrategy="simple"
          numberOfLines={1}
          color={item.active ? theme['c-primary'] : theme['c-350']}
          opacity={item.active ? 1 : 0.6}
          size={item.active ? ACTIVE_FONT_SIZE : FONT_SIZE}
        >{item.text}</AnimatedColorText>
      ))}
    </View>
  )
})

const styles = createStyle({
  container: {
    alignSelf: 'stretch',
    height: LINE_HEIGHT * 2 + ACTIVE_LINE_HEIGHT + 12,
    paddingTop: 12,
    paddingHorizontal: 20,
    justifyContent: 'center',
  },
  lineText: {
    textAlign: 'center',
  },
})
