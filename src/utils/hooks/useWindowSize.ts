import { useEffect, useState } from 'react'
import { type SizeHandler, windowSizeTools } from '@/utils/windowSizeTools'

export default () => {
  const [size, setSize] = useState(windowSizeTools.getSize())

  useEffect(() => {
    const onChange: SizeHandler = (size) => {
      setSize(size)
    }

    const remove = windowSizeTools.onSizeChanged(onChange)
    // 挂载前尺寸可能已变化（旋转时整棵树切换重挂），
    // 初始 state 是旧值且错过了通知，这里主动同步一次。
    const currentSize = windowSizeTools.getSize()
    setSize(prev => (prev.width == currentSize.width && prev.height == currentSize.height ? prev : currentSize))
    return () => {
      remove()
    }
  }, [])

  return size
}
