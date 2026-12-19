import { useCallback } from 'react'
import { useTvStore } from '../store/tvStore'

/**
 * Which channels show up while browsing.
 *
 * 18+ channels need the adult setting. Channels with no working source are
 * hidden unless "Show offline channels" is on - they stay reachable through
 * search, My List and Continue Watching, where they carry an Offline badge.
 */
export function useChannelFilter() {
  const adultEnabled = useTvStore((state) => state.settings.adultContentEnabled)
  const showOffline = useTvStore((state) => state.settings.showOfflineChannels)
  return useCallback(
    (ch) => (adultEnabled || !ch.isAdult) && (showOffline || !ch.maybeOffline),
    [adultEnabled, showOffline],
  )
}
