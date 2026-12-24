import { scaleSizeW } from '@/utils/pixelRatio'

// PageContent 已按实测安全区加 paddingLeft（灵动岛横屏约 59pt），
// 这里再叠固定边距会让左侧留空过大，只保留安全区的灵动岛距离。
export const marginLeftRaw = 0
export const marginLeft = scaleSizeW(marginLeftRaw)
