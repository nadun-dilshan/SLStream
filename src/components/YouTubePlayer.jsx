import { useEffect, useState } from 'react'
import { ArrowLeft, Check, Share2, SkipBack, SkipForward } from 'lucide-react'
import FavoriteButton from './FavoriteButton'
import { useTvStore } from '../store/tvStore'

/**
 * Player for channels that broadcast through an official YouTube live stream.
 * YouTube supplies the video controls (play, volume, quality, fullscreen);
 * this component adds the channel bar and channel zapping around it.
 */
export default function YouTubePlayer({ channel, onNext, onPrevious, onBack }) {
  const autoplay = useTvStore((state) => state.settings.autoplay)
  const muted = useTvStore((state) => state.settings.muted)
  const [shareCopied, setShareCopied] = useState(false)

  // "live_stream?channel=" always resolves to whatever the channel is airing now
  const params = new URLSearchParams({
    channel: channel.youtubeId,
    autoplay: autoplay ? '1' : '0',
    mute: muted ? '1' : '0',
    playsinline: '1',
    rel: '0',
  })
  const src = `https://www.youtube.com/embed/live_stream?${params}`

  // Up/Down zap channels, like the HLS player. Only while focus is on our page:
  // once the viewer clicks into the video, keys belong to YouTube.
  useEffect(() => {
    const onKeyDown = (event) => {
      const tagName = document.activeElement?.tagName?.toLowerCase()
      if (tagName === 'input' || tagName === 'textarea' || tagName === 'select') return
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        onPrevious?.()
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        onNext?.()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onNext, onPrevious])

  const shareChannel = async () => {
    const url = `${window.location.origin}/live/${channel.id}`
    try {
      if (navigator.share) {
        await navigator.share({ title: `${channel.name} - SLStream`, text: `Watch ${channel.name} live on SLStream`, url })
      } else {
        await navigator.clipboard.writeText(url)
        setShareCopied(true)
        setTimeout(() => setShareCopied(false), 2000)
      }
    } catch {
      // Share dismissed - nothing to do
    }
  }

  return (
    <section className="flex h-screen flex-col bg-black">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-[#0b0b0b] px-3 py-2 sm:px-5 tv:px-8 tv:py-4">
        <div className="flex min-w-0 items-center gap-3">
          {onBack && (
            <button type="button" aria-label="Go back" onClick={onBack} className="player-button">
              <ArrowLeft />
            </button>
          )}
          {channel.logo && (
            <img
              src={channel.logo}
              alt=""
              className="hidden h-10 w-10 rounded-lg border border-white/10 bg-white/10 object-contain p-1 sm:block tv:h-16 tv:w-16"
              onError={(event) => {
                event.currentTarget.style.display = 'none'
              }}
            />
          )}
          <div className="min-w-0">
            <h1 className="truncate text-base font-black sm:text-xl tv:text-4xl">{channel.name}</h1>
            <p className="flex items-center gap-2 text-[0.65rem] font-bold uppercase tracking-widest text-white/45 tv:text-base">
              <span className="inline-flex items-center gap-1 text-red-300">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-400" />
                Live
              </span>
              <span className="truncate">{channel.category} · via YouTube</span>
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button type="button" aria-label="Previous channel" onClick={onPrevious} className="player-button">
            <SkipBack />
          </button>
          <button type="button" aria-label="Next channel" onClick={onNext} className="player-button">
            <SkipForward />
          </button>
          <FavoriteButton channel={channel} compact />
          <button
            type="button"
            aria-label="Share channel link"
            title={shareCopied ? 'Link copied!' : 'Share'}
            onClick={shareChannel}
            className="player-button"
          >
            {shareCopied ? <Check /> : <Share2 />}
          </button>
        </div>
      </header>

      <iframe
        key={channel.youtubeId}
        src={src}
        title={`${channel.name} live`}
        className="min-h-0 w-full flex-1 border-0"
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
        allowFullScreen
        // The site-wide policy is "no-referrer", but YouTube refuses to play
        // embeds that do not say which site they are on
        referrerPolicy="strict-origin-when-cross-origin"
      />
    </section>
  )
}
