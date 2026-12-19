import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Home, ShieldAlert } from 'lucide-react'
import allChannels, { channelIndex, channelsByCategory, channelByNumber } from '../lib/allChannels'
import VideoPlayer from '../components/VideoPlayer'
import YouTubePlayer from '../components/YouTubePlayer'
import { useTvStore } from '../store/tvStore'
import Seo from '../components/Seo'

// Total channel count - stable, computed once
const TOTAL = allChannels.length

export default function Player() {
  const { id } = useParams()
  const navigate = useNavigate()
  const setCurrentChannel = useTvStore((state) => state.setCurrentChannel)
  const adultEnabled = useTvStore((state) => state.settings.adultContentEnabled)
  // Channel whose HLS sources all failed this session - it falls back to YouTube
  const [hlsFailedId, setHlsFailedId] = useState(null)

  // O(1) Map lookup instead of O(n) findIndex + array access
  const channel = channelIndex.get(id) ?? null
  const index = useMemo(
    () => (channel ? allChannels.indexOf(channel) : -1),
    [channel],
  )

  // 18+ channels stay locked until enabled in Settings - this also covers
  // direct links, channel zapping and number tuning, not just the cards.
  const isLocked = Boolean(channel?.isAdult) && !adultEnabled

  useEffect(() => {
    if (channel && !isLocked) setCurrentChannel(channel)
  }, [channel, isLocked, setCurrentChannel])

  if (!channel) {
    return (
      <>
        <Seo title="Channel Not Found" description="The requested live TV channel is not available in the SLStream catalog." noIndex />
        <div className="grid min-h-screen place-items-center bg-[#0b0b0b] px-6 text-center">
          <div>
            <p className="text-3xl font-black tv:text-6xl">Channel not found</p>
            <p className="mt-3 text-white/55 tv:text-2xl">The live channel you requested is not in the catalog.</p>
            <Link to="/" className="mt-6 inline-flex min-h-12 items-center gap-2 rounded-full bg-[#e50914] px-6 font-bold text-white transition hover:bg-[#f6121d] focus:outline-none focus:ring-4 focus:ring-[#e50914]/50 tv:min-h-20 tv:px-10 tv:text-3xl">
              <Home className="h-5 w-5 tv:h-9 tv:w-9" />
              Go Home
            </Link>
          </div>
        </div>
      </>
    )
  }

  if (isLocked) {
    return (
      <>
        <Seo title="Restricted Channel" description="This channel is restricted to adults." noIndex />
        <div className="grid min-h-screen place-items-center bg-[#0b0b0b] px-6 text-center">
          <div>
            <ShieldAlert className="mx-auto h-12 w-12 text-orange-300 tv:h-20 tv:w-20" />
            <p className="mt-4 text-3xl font-black tv:text-6xl">18+ channel</p>
            <p className="mt-3 text-white/55 tv:text-2xl">Enable adult content in Settings to watch this channel.</p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <Link to="/settings" className="inline-flex min-h-12 items-center gap-2 rounded-full border border-white/15 bg-white/10 px-6 font-bold text-white transition hover:bg-white/20 focus:outline-none focus:ring-4 focus:ring-[#e50914]/50 tv:min-h-20 tv:px-10 tv:text-3xl">
                Open Settings
              </Link>
              <Link to="/" className="inline-flex min-h-12 items-center gap-2 rounded-full bg-[#e50914] px-6 font-bold text-white transition hover:bg-[#f6121d] focus:outline-none focus:ring-4 focus:ring-[#e50914]/50 tv:min-h-20 tv:px-10 tv:text-3xl">
                <Home className="h-5 w-5 tv:h-9 tv:w-9" />
                Go Home
              </Link>
            </div>
          </div>
        </div>
      </>
    )
  }

  const isAllowed = (ch) => adultEnabled || !ch.isAdult
  // Read at call time (not subscribed) so a failing stream does not re-render the player
  const isWorking = (ch) => !ch.maybeOffline && !useTvStore.getState().offlineIds.includes(ch.id)

  /**
   * Channel zapping: walk the lineup in the given direction, skipping locked
   * 18+ channels and channels known to be offline. If nothing healthy is
   * left, fall back to the nearest allowed channel.
   */
  const step = (direction) => {
    let fallback = null
    for (let n = 1; n < TOTAL; n++) {
      const candidate = allChannels[(index + direction * n + TOTAL * n) % TOTAL]
      if (!isAllowed(candidate)) continue
      if (isWorking(candidate)) return navigate(`/live/${candidate.id}`)
      fallback ||= candidate
    }
    if (fallback) navigate(`/live/${fallback.id}`)
  }
  const goNext = () => step(1)
  const goPrevious = () => step(-1)

  // Fallback when a stream dies: jump to the next healthy channel in the same category
  const goNextInCategory = () => {
    const list = channelsByCategory.get(channel.category) ?? []
    if (list.length < 2) return goNext()
    const i = list.indexOf(channel)
    for (let step = 1; step < list.length; step++) {
      const candidate = list[(i + step) % list.length]
      if (isAllowed(candidate) && isWorking(candidate)) {
        return navigate(`/live/${candidate.id}`)
      }
    }
    goNext()
  }

  // YouTube is the main player when the channel has no working HLS source,
  // and the fallback when its HLS sources fail while watching.
  const useYoutube = Boolean(channel.youtubeId) && (channel.hlsOffline || hlsFailedId === channel.id)

  return (
    <div className="relative min-h-screen bg-black">
      <Seo
        title={`${channel.name} Live`}
        description={`Watch ${channel.name} live on SLStream. Category: ${channel.category}.`}
        image={channel.logo || '/favicon.svg'}
        type="video.other"
      />
      {useYoutube ? (
        <YouTubePlayer channel={channel} onNext={goNext} onPrevious={goPrevious} onBack={() => navigate(-1)} />
      ) : (
        <VideoPlayer
          channel={channel}
          onExhausted={
            channel.youtubeId
              ? () => {
                  setHlsFailedId(channel.id)
                  return true
                }
              : undefined
          }
          onNext={goNext}
          onPrevious={goPrevious}
          onNextInCategory={goNextInCategory}
          onTune={(number) => {
            const target = channelByNumber.get(number)
            if (target && isAllowed(target)) navigate(`/live/${target.id}`)
          }}
          onBack={() => navigate(-1)}
        />
      )}
    </div>
  )
}
