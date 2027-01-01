/**
 * 图标：24 网格、1.8 描边、圆角端点，统一手写路径。
 * 不引图标库：体积、风格一致性、以及"少一个依赖"都是理由。
 */

import type { ReactNode, SVGProps } from 'react';

const ICONS = {
  /* 「我的」：单人轮廓 —— 底部三栏的第三颗星，不用头像照片占位 */
  user: (
    <>
      <circle cx="12" cy="8.2" r="3.6" />
      <path d="M5.2 20a6.8 6.8 0 0113.6 0" />
    </>
  ),
  /* 文件夹：库内卡片与视图分组 */
  folder: (
    <path d="M3.5 7.5a2 2 0 012-2h3.3l1.8 2h8a2 2 0 012 2v7a2 2 0 01-2 2h-13a2 2 0 01-2-2v-9z" />
  ),
  folderOpen: (
    <path d="M3.5 7.5a2 2 0 012-2h3.3l1.8 2h7.9a2 2 0 012 2v1.2H6.4a1.6 1.6 0 00-1.55 1.2L3.5 17.5v-10zm1.35 11h13.5a1.6 1.6 0 001.55-1.2l1.2-5.1a1.2 1.2 0 00-1.17-1.5H6.4a1.6 1.6 0 00-1.55 1.2L3.65 17a1.2 1.2 0 001.2 1.5z" />
  ),
  folderPlus: (
    <>
      <path d="M3.5 7.5a2 2 0 012-2h3.3l1.8 2h8a2 2 0 012 2v7a2 2 0 01-2 2h-13a2 2 0 01-2-2v-9z" />
      <path d="M12 11v4.5M9.75 13.25h4.5" />
    </>
  ),
  collapseAll: (
    <>
      <path d="M7 9l5-4 5 4" />
      <path d="M7 15l5 4 5-4" />
    </>
  ),
  expandAll: (
    <>
      <path d="M7 5l5 4 5-4" />
      <path d="M7 19l5-4 5 4" />
    </>
  ),
  /* 知识库：一本合起的书 */
  library: (
    <>
      <path d="M4 19.5A2.5 2.5 0 016.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z" />
    </>
  ),
  mindmap: <path d="M6 6h4v4H6V6zm8 0h4v4h-4V6zm0 8h4v4h-4v-4zM10 8h4m-2 0v8h2" />,
  /* 时间流 / 正文段落的行纹：编辑器块菜单与搜索结果的卡片类型都复用它 */
  stream: <path d="M4 7h9M4 12h13M4 17h7" />,
  // 白板：三块错落的空间卡片
  board: (
    <path d="M4 5a1 1 0 011-1h5a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1V5zm9 2a1 1 0 011-1h5a1 1 0 011 1v5a1 1 0 01-1 1h-5a1 1 0 01-1-1V7zM5 14a1 1 0 011-1h4a1 1 0 011 1v5a1 1 0 01-1 1H6a1 1 0 01-1-1v-5z" />
  ),
  // 看板：三列高度不同的泳道
  kanban: (
    <path d="M4 5a1 1 0 011-1h3a1 1 0 011 1v14a1 1 0 01-1 1H5a1 1 0 01-1-1V5zm6.5 0a1 1 0 011-1h3a1 1 0 011 1v9a1 1 0 01-1 1h-3a1 1 0 01-1-1V5zM17 5a1 1 0 011-1h2a1 1 0 011 1v11a1 1 0 01-1 1h-2a1 1 0 01-1-1V5z" />
  ),
  // 收件箱：未归类主库
  inbox: (
    <path d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
  ),
  // 全部卡片：两张叠放的卡片（前景 + 后景错位），不是一个"8"
  cards: (
    <>
      <rect x="8" y="3" width="12.5" height="12.5" rx="2.2" />
      <rect x="3.5" y="8.5" width="12.5" height="12.5" rx="2.2" />
    </>
  ),
  // 视图 / 挂载：三列视图隐喻
  pinView: (
    <path d="M9 17V7m0 10a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2h2a2 2 0 012 2m0 10a2 2 0 002 2h2a2 2 0 002-2M9 7a2 2 0 012-2h2a2 2 0 012 2m0 10V7m0 10a2 2 0 002 2h2a2 2 0 002-2V7a2 2 0 00-2-2h-2a2 2 0 00-2 2" />
  ),
  // 跨库 / 外链：右上箭头
  arrowUpRight: <path d="M7 17L17 7M7 7h10v10" />,
  sparkle: <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />,
  detach: (
    <path d="M14 4h6v6m0-6L10 14M18 13v5a2 2 0 01-2 2H6a2 2 0 01-2-2V8a2 2 0 012-2h5" />
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  // 放大：左下 / 右上对角箭头，把"一小块输入"展开成整页
  expand: <path d="M4 9V4h5M4 4l5 5M20 15v5h-5M20 20l-5-5" />,
  trash: (
    <path d="M4 7h16m-10 4v6m4-6v6M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12M9 7V4a1 1 0 011-1h4a1 1 0 011 1v3" />
  ),
  archive: (
    <>
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <path d="M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8M10 12h4" />
    </>
  ),
  check: <path d="M5 12.5l4.2 4.2L19 6.5" />,
  close: <path d="M6 18L18 6M6 6l12 12" />,
  table: (
    <path d="M3 5a2 2 0 012-2h14a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V5zm0 5h18M3 15h18M9 3v18" />
  ),
  folderMove: (
    <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7zm9 4v5m0 0l-2-2m2 2l2-2" />
  ),
  chevronRight: <path d="M9 5l7 7-7 7" />,
  chevronDown: <path d="M19 9l-7 7-7-7" />,
  chevronUp: <path d="M5 15l7-7 7 7" />,
  chevronLeft: <path d="M15 5l-7 7 7 7" />,
  arrowLeft: <path d="M19 12H5m0 0l6 6m-6-6l6-6" />,
  arrowUp: <path d="M12 19V5m0 0l-6 6m6-6l6 6" />,
  arrowDown: <path d="M12 5v14m0 0l6-6m-6 6l-6-6" />,
  undo: <path d="M9 14L4 9l5-5m-5 5h11a5 5 0 010 10h-3" />,
  redo: <path d="M15 14l5-5-5-5m5 5H9a5 5 0 000 10h3" />,
  keyboard: (
    <>
      <rect x="2.5" y="6" width="19" height="12" rx="2.5" />
      <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 13.5h.01M10 13.5h.01M14 13.5h.01M18 13.5h.01M8 17h8" />
    </>
  ),
  camera: (
    <>
      <path d="M3.5 8.5A1.5 1.5 0 015 7h2.2l1.4-2h6.8l1.4 2H19a1.5 1.5 0 011.5 1.5v9A1.5 1.5 0 0119 19H5a1.5 1.5 0 01-1.5-1.5v-9z" />
      <circle cx="12" cy="13" r="3.4" />
    </>
  ),
  scan: (
    <path d="M4 8V5a1 1 0 011-1h3M20 8V5a1 1 0 00-1-1h-3M4 16v3a1 1 0 001 1h3M20 16v3a1 1 0 01-1 1h-3M7.5 12h9" />
  ),
  attachment: (
    <path d="M20.5 11.5l-8.4 8.4a5 5 0 01-7.07-7.07l9.19-9.19a3.4 3.4 0 014.81 4.81l-9.2 9.19a1.8 1.8 0 01-2.54-2.54l8.4-8.4" />
  ),
  highlight: (
    <path d="M15.5 4.5l4 4L9.5 18.5H5v-4.5L15.5 4.5zM13 7l4 4M4 21h16" />
  ),
  status: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" />
    </>
  ),
  send: <path d="M5 12h14M13 6l6 6-6 6" />,
  edit: (
    <path d="M15.232 5.232l3.536 3.536M9 11l6.232-6.232a2.5 2.5 0 113.536 3.536L12.536 14.536H9V11z" />
  ),
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 012-2h9" />
    </>
  ),
  list: <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />,
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="M21 16l-5-5-9 9" />
    </>
  ),
  code: <path d="M8 9l-3 3 3 3M16 9l3 3-3 3M13 5l-2 14" />,
  quote: <path d="M7 7h4v4a4 4 0 01-4 4V7zm9 0h4v4a4 4 0 01-4 4V7z" />,
  todo: (
    <>
      <rect x="3.5" y="4.5" width="6" height="6" rx="1.5" />
      <path d="M13 7h7M13 12h7M13 17h7M5 7.2l1.2 1.2L9 5.8" />
    </>
  ),
  divider: <path d="M4 12h16M8 7h8M8 17h8" />,
  heading: <path d="M6 5v14M18 5v14M6 12h12" />,
  link: (
    <path d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
  ),
  calendar: (
    <path d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
  ),
  search: <path d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0z" />,
  settings: (
    <>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06A1.65 1.65 0 009 4.6a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06A1.65 1.65 0 0019.4 9v0a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z" />
    </>
  ),
  database: (
    <path d="M4 6c0-1.66 3.58-3 8-3s8 1.34 8 3-3.58 3-8 3-8-1.34-8-3zm0 0v12c0 1.66 3.58 3 8 3s8-1.34 8-3V6M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" />
  ),
  more: (
    <>
      <circle cx="12" cy="5.6" r="1.35" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.35" fill="currentColor" stroke="none" />
      <circle cx="12" cy="18.4" r="1.35" fill="currentColor" stroke="none" />
    </>
  ),
  layers: <path d="M12 3l9 5-9 5-9-5 9-5zM3 12l9 5 9-5M3 16.5l9 5 9-5" />,
  refresh: <path d="M20 11a8 8 0 10-2.34 5.66M20 4v7h-7" />,
  download: <path d="M12 3v12m0 0l4-4m-4 4l-4-4M4 19h16" />,
  alert: (
    <path d="M12 9v4m0 3h.01M10.29 3.86l-8.02 13.07A2 2 0 004 20h16a2 2 0 001.73-3.07L13.71 3.86a2 2 0 00-3.42 0z" />
  ),
  eye: <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7zm10 3a3 3 0 100-6 3 3 0 000 6z" />,
  clock: <path d="M12 7v5l3 2M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />,
  flame: (
    <path d="M12 3c.5 3.5 3 5 3 8a4 4 0 01-8 0c0-2 1.5-3.5 2-5 .5 1.5 2 2 2 0 0-1.5 1-3 1-4z" />
  ),
  phone: (
    <path d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" />
  ),
  tablet: (
    <path d="M12 18h.01M6 21h12a2 2 0 002-2V5a2 2 0 00-2-2H6a2 2 0 00-2 2v14a2 2 0 002 2z" />
  ),
  grip: (
    <>
      <circle cx="9" cy="6" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="15" cy="6" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="9" cy="12" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="9" cy="18" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="15" cy="18" r="1.3" fill="currentColor" stroke="none" />
    </>
  ),
  pin: <path d="M12 17v4M8 3h8m-1 0v6l3 4H6l3-4V3" />,
  sparkles: (
    <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3zM18.5 15.5l.7 1.9 1.9.7-1.9.7-.7 1.9-.7-1.9-1.9-.7 1.9-.7.7-1.9z" />
  ),
  target: <path d="M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-4.5 0a4.5 4.5 0 11-9 0 4.5 4.5 0 019 0zM12 11.2h.01" />,
  /* v3.2：分享 / 导出 / 导入 —— 分享面板与设置页使用 */
  share: (
    <>
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
    </>
  ),
  upload: <path d="M12 21V9m0 0l-4 4m4-4l4 4M4 4h16" />,
  file: (
    <path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8l-5-5zm0 0v5h5M9 13h6M9 17h6" />
  ),
  print: (
    <path d="M6 9V3h12v6M6 18H4a1 1 0 01-1-1v-5a2 2 0 012-2h14a2 2 0 012 2v5a1 1 0 01-1 1h-2M6 14h12v7H6v-7z" />
  ),
  tag: <path d="M20.6 13.4l-7.2 7.2a2 2 0 01-2.8 0L3 13V3h10l7.6 7.6a2 2 0 010 2.8zM7.5 7.5h.01" />,
  sidebar: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.2" />
      <path d="M9.5 4.5v15" />
    </>
  ),
  panelRight: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.2" />
      <path d="M14.5 4.5v15" />
    </>
  ),
  columns: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.2" />
      <path d="M12 4.5v15" />
    </>
  ),
  shrink: <path d="M9 4v5H4M4 4l5 5M15 20v-5h5M20 20l-5-5" />,
  /* v3.3：PDF 阅读视图 & 手写墨迹工具 */
  pdf: (
    <>
      <path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8l-5-5z" />
      <path d="M14 3v5h5M8.5 15.5h7M8.5 12.5h4.5" />
    </>
  ),
  pen: <path d="M16.5 3.5a2.12 2.12 0 013 3L8 18l-4.5 1.5L5 15 16.5 3.5z" />,
  highlighter: (
    <>
      <path d="M15.5 4.5l4 4L10 18H5.5v-4.5l10-9z" />
      <path d="M12.5 7.5l4 4M4 21h9" />
    </>
  ),
  eraser: (
    <>
      <path d="M20 20H9.5l-5-5a2.1 2.1 0 010-3L13 3.5a2.1 2.1 0 013 0l4.5 4.5a2.1 2.1 0 010 3L12.5 19" />
      <path d="M8.5 8l7.5 7.5" />
    </>
  ),
  crop: <path d="M6.5 3v12.5a2 2 0 002 2H21M3 6.5h12.5a2 2 0 012 2V21" />,
  hand: (
    <path d="M18 11V6a1.5 1.5 0 00-3 0v3M15 9V4.5a1.5 1.5 0 00-3 0V9m0 0V5.5a1.5 1.5 0 00-3 0V12m0 0l-1.8-1.8a1.5 1.5 0 00-2.1 2.1l3.6 5.2A5 5 0 0012.8 20h1.7a5 5 0 005-5v-4a1.5 1.5 0 00-1.5-1.5" />
  ),
  cloud: (
    <path d="M6.5 19h11a4.5 4.5 0 00.9-8.91A6 6 0 006.64 8.5 4 4 0 006.5 19z" />
  ),
  bookOpen: (
    <path d="M2 5.5A2.5 2.5 0 014.5 3H11a2 2 0 012 2v15.5a1.5 1.5 0 00-1.5-1.5H4.5A2.5 2.5 0 012 16.5v-11zm20 0A2.5 2.5 0 0019.5 3H13a2 2 0 00-2 2v15.5a1.5 1.5 0 011.5-1.5h7a2.5 2.5 0 002.5-2.5v-11z" />
  ),
  calculator: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M8 7h8M8 12h.01M12 12h.01M16 12h.01M8 16h.01M12 16h.01M16 16h.01" />
    </>
  ),
  flip: (
    <path d="M4 10h16l-4-4M20 14H4l4 4" />
  ),
  lock: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="2.2" />
      <path d="M8 11V7.5a4 4 0 018 0V11" />
    </>
  ),
  unlock: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="2.2" />
      <path d="M8 11V7.5a4 4 0 017.4-2.1" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2.5 12h2M19.5 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </>
  ),
  moon: (
    <path d="M20.5 14.5A8.5 8.5 0 019.5 3.5a8.5 8.5 0 1011 11z" />
  ),
  graph: (
    <>
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="18" cy="7" r="2.5" />
      <circle cx="12" cy="18" r="2.5" />
      <path d="M8.3 6.8l7.2.4M7.4 8.1l3.6 7.6M16.7 9.1l-3.6 6.6" />
    </>
  ),
  restore: (
    <>
      <path d="M3 12a9 9 0 103-6.7L3 8" />
      <path d="M3 3v5h5" />
    </>
  ),
  puzzle: (
    <path d="M10.5 4.5a2 2 0 114 0V6h3a1.5 1.5 0 011.5 1.5v3h1.5a2 2 0 110 4H19v3a1.5 1.5 0 01-1.5 1.5h-3v-1.5a2 2 0 10-4 0V19h-3A1.5 1.5 0 016 17.5v-3H4.5a2 2 0 110-4H6v-3A1.5 1.5 0 017.5 6h3V4.5z" />
  ),
  /* 数学公式：Σ 求和符号 */
  formula: <path d="M18 6H7l6 6-6 6h11" />,
  /* 起始页：罗盘 */
  compass: (
    <>
      <circle cx="12" cy="12" r="9" />
      <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
    </>
  ),
  /* MCP 外部连接插头 */
  plug: (
    <>
      <path d="M12 22v-5" />
      <path d="M9 8V2M15 8V2" />
      <path d="M18 8v5a6 6 0 01-12 0V8h12z" />
    </>
  ),
  /* 上下分屏 */
  rows: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 12h18" />
    </>
  ),
  /* 双向互换 */
  swap: (
    <>
      <path d="M7 7h12l-3-3M17 17H5l3 3" />
      <path d="M19 7l-3 3M5 17l3-3" />
    </>
  ),
  /* 语言切换地球仪 */
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3.6 9h16.8M3.6 15h16.8" />
      <path d="M12 3a13.5 13.5 0 010 18 13.5 13.5 0 010-18z" />
    </>
  ),
  sliders: (
    <>
      <line x1="4" y1="21" x2="4" y2="14" />
      <line x1="4" y1="10" x2="4" y2="3" />
      <line x1="12" y1="21" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12" y2="3" />
      <line x1="20" y1="21" x2="20" y2="16" />
      <line x1="20" y1="12" x2="20" y2="3" />
      <line x1="1" y1="14" x2="7" y2="14" />
      <line x1="9" y1="8" x2="15" y2="8" />
      <line x1="17" y1="16" x2="23" y2="16" />
    </>
  ),
  /* 知识地图：三折制图版图 */
  map: (
    <>
      <polygon points="3 6.5 9 4 15 6.5 21 4 21 17.5 15 20 9 17.5 3 20 3 6.5" />
      <path d="M9 4v13.5M15 6.5V20" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName;
  className?: string;
  strokeWidth?: number;
}

export function Icon({ name, className = 'h-4 w-4', strokeWidth = 1.8, ...rest }: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {ICONS[name]}
    </svg>
  );
}

export const ICON_NAMES = Object.keys(ICONS) as IconName[];