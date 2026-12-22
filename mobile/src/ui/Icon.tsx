import { SymbolView } from 'expo-symbols'
import type { ComponentProps } from 'react'

const icons = {
  branch: { ios: 'point.topleft.down.to.point.bottomright.curvepath', android: 'fork_right', web: 'fork_right' },
  system: { ios: 'cube', android: 'view_in_ar', web: 'view_in_ar' },
  code: { ios: 'chevron.left.forwardslash.chevron.right', android: 'code', web: 'code' },
  sidebar: { ios: 'sidebar.left', android: 'view_sidebar', web: 'view_sidebar' },
  right: { ios: 'arrow.right', android: 'arrow_forward', web: 'arrow_forward' },
  live: { ios: 'waveform', android: 'graphic_eq', web: 'graphic_eq' },
  pin: { ios: 'pin', android: 'push_pin', web: 'push_pin' },
  unpin: { ios: 'pin.slash', android: 'push_pin', web: 'push_pin' },
  archive: { ios: 'archivebox', android: 'archive', web: 'archive' },
  copy: { ios: 'doc.on.doc', android: 'content_copy', web: 'content_copy' },
  reply: { ios: 'arrowshape.turn.up.left', android: 'reply', web: 'reply' },
  fork: { ios: 'arrow.triangle.branch', android: 'fork_right', web: 'fork_right' },
  expand: { ios: 'arrow.up.left.and.arrow.down.right', android: 'open_in_full', web: 'open_in_full' },
  latest: { ios: 'arrow.down', android: 'arrow_downward', web: 'arrow_downward' },
  back: { ios: 'chevron.left', android: 'arrow_back_ios_new', web: 'arrow_back_ios_new' },
  more: { ios: 'ellipsis', android: 'more_horiz', web: 'more_horiz' },
  attach: { ios: 'paperclip', android: 'attach_file', web: 'attach_file' },
  camera: { ios: 'camera', android: 'photo_camera', web: 'photo_camera' },
  changes: { ios: 'plusminus', android: 'difference', web: 'difference' },
  flip: { ios: 'arrow.triangle.2.circlepath.camera', android: 'flip_camera_ios', web: 'flip_camera_ios' },
  rename: { ios: 'pencil', android: 'edit', web: 'edit' },
  check: { ios: 'checkmark', android: 'check', web: 'check' },
  close: { ios: 'xmark', android: 'close', web: 'close' },
  phone: { ios: 'iphone', android: 'smartphone', web: 'smartphone' },
  share: { ios: 'square.and.arrow.up', android: 'share', web: 'share' },
  computer: { ios: 'laptopcomputer', android: 'laptop', web: 'laptop' },
  document: { ios: 'doc', android: 'description', web: 'description' },
  up: { ios: 'chevron.up', android: 'keyboard_arrow_up', web: 'keyboard_arrow_up' },
  down: { ios: 'chevron.down', android: 'keyboard_arrow_down', web: 'keyboard_arrow_down' },
  folder: { ios: 'folder', android: 'folder', web: 'folder' },
  folders: { ios: 'square.stack', android: 'folder_copy', web: 'folder_copy' },
  mic: { ios: 'mic', android: 'mic', web: 'mic' },
  model: { ios: 'cpu', android: 'memory', web: 'memory' },
  new: { ios: 'square.and.pencil', android: 'edit_square', web: 'edit_square' },
  next: { ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' },
  options: { ios: 'slider.horizontal.3', android: 'tune', web: 'tune' },
  plus: { ios: 'plus', android: 'add', web: 'add' },
  photo: { ios: 'photo.on.rectangle', android: 'image', web: 'image' },
  plan: { ios: 'list.bullet.clipboard', android: 'assignment', web: 'assignment' },
  retry: { ios: 'arrow.clockwise', android: 'refresh', web: 'refresh' },
  search: { ios: 'magnifyingglass', android: 'search', web: 'search' },
  send: { ios: 'arrow.up', android: 'arrow_upward', web: 'arrow_upward' },
  shield: { ios: 'checkmark.shield', android: 'verified_user', web: 'verified_user' },
  stop: { ios: 'stop.fill', android: 'stop', web: 'stop' },
  later: { ios: 'clock', android: 'schedule', web: 'schedule' },
  team: { ios: 'person.3', android: 'groups', web: 'groups' },
  thread: { ios: 'bubble.left', android: 'chat_bubble_outline', web: 'chat_bubble_outline' },
  waveform: { ios: 'waveform', android: 'graphic_eq', web: 'graphic_eq' },
} as const satisfies Record<string, ComponentProps<typeof SymbolView>['name']>

export type IconName = keyof typeof icons

export function Icon({ name, color, size = 18 }: { name: IconName; color: string; size?: number }) {
  return <SymbolView name={icons[name]} tintColor={color} size={size} />
}
