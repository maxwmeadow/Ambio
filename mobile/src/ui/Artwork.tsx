import { Image, StyleSheet, useColorScheme, View, type ImageSourcePropType } from 'react-native'
import { CHAT_DELIVERY, clientLabel } from '@shared/agentDelivery.ts'
import { AMBIO_CHAT_CLIENT } from '@shared/agentTeams.ts'
import { BADGE_SIZE, MAX_VISUAL_SLICES, diagonalSlices } from '@shared/clientBadge.ts'
import { Icon } from './Icon'
import { usePalette } from './theme'

// Local copies of the desktop connector marks. No remote images in a transcript.
const marks: Record<string, ImageSourcePropType> = {
  'claude-code': require('../../assets/remote/claude.png'),
  codex: require('../../assets/remote/codex.png'),
  'antigravity-cli': require('../../assets/remote/antigravity.png'),
  'copilot-cli': require('../../assets/remote/githubcopilot.png'),
  'cursor-cli': require('../../assets/remote/cursor.png'),
  'devin-cli': require('../../assets/remote/devin.png'),
  grok: require('../../assets/remote/grok.png'),
  muse: require('../../assets/remote/meta.png'),
  [CHAT_DELIVERY]: require('../../assets/icon.png'),
}

export const agentName = (client: string) => clientLabel(client).replace(/ CLI$/, '')

export function AgentMark({ client, size = 22 }: { client: string; size?: number }) {
  const palette = usePalette()
  if (client === AMBIO_CHAT_CLIENT) client = CHAT_DELIVERY
  const source = marks[client]
  if (!source) return <Icon name="model" color={palette.muted} size={size} />
  const monochrome = ['codex', 'copilot-cli', 'cursor-cli', 'grok', 'devin-cli'].includes(client)
  return <Image accessible={false} source={source} resizeMode="contain"
    style={{ width: size, height: size, tintColor: monochrome ? palette.ink : undefined, borderRadius: client === CHAT_DELIVERY ? 5 : 0 }} />
}

/** The desktop's diagonal team mark. Rotate the bands and counter-rotate their contents. */
export function TeamMark({ clients, size = 38 }: { clients?: string[]; size?: number }) {
  const palette = usePalette()
  const shown = clients?.slice(-MAX_VISUAL_SLICES) ?? []
  if (!shown.length) return <Icon name="team" size={size * 0.8} color={palette.accent} />
  if (shown.length === 1) return <AgentMark client={shown[0]} size={size} />
  const diagonal = size * Math.SQRT2
  const height = diagonal / shown.length
  return (
    <View style={{ width: size, height: size, overflow: 'hidden' }}>
      <View style={{ position: 'absolute', width: diagonal, height: diagonal, left: (size - diagonal) / 2,
        top: (size - diagonal) / 2, transform: [{ rotate: '-45deg' }] }}>
        {diagonalSlices(shown.length).map(({ xPct, sizePx }, i) => {
          const width = Math.max(6, Math.round(sizePx * size / BADGE_SIZE))
          return (
            <View key={shown[i]} style={{ height, overflow: 'hidden', backgroundColor: i % 2 ? palette.surface : 'transparent' }}>
              <View style={{ position: 'absolute', left: (diagonal - width) / 2, top: diagonal * xPct / 100 - i * height - width / 2,
                transform: [{ rotate: '45deg' }] }}>
                <AgentMark client={shown[i]} size={width} />
              </View>
              {i > 0 && <View style={{ height: Math.max(1, size / 24), backgroundColor: '#7d8f86' }} />}
            </View>
          )
        })}
      </View>
    </View>
  )
}

/** Bottom anchoring keeps the lookout above the list regardless of the safe area. */
export function Lookout({ miniature = false }: { miniature?: boolean }) {
  const night = useColorScheme() === 'dark'
  const source = night ? require('../../assets/remote/night.png') : require('../../assets/remote/day.png')
  return (
    <View pointerEvents="none" style={[miniature ? styles.circle : styles.banner, { backgroundColor: night ? '#08232b' : '#103b3b' }]}>
      <Image accessible={false} source={source} fadeDuration={0} style={[styles.art, miniature && styles.crop]} />
    </View>
  )
}

const styles = StyleSheet.create({
  banner: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
  art: { position: 'absolute', bottom: 0, right: 0, width: '100%', height: undefined, aspectRatio: 393 / 330 },
  circle: { width: 108, height: 108, borderRadius: 54, overflow: 'hidden' },
  crop: { width: '210%', right: '-5%' },
})
