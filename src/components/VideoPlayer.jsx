import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Hls from 'hls.js'
import {
  AlertTriangle,
  Maximize,
  Minimize,
  Check,
  Pause,
  PictureInPicture2,
  Play,
  Settings2,
  Share2,
  RotateCcw,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  ArrowLeft,
} from 'lucide-react'
import FavoriteButton from './FavoriteButton'
import { useTvStore } from '../store/tvStore'
import useOnlineStatus from '../hooks/useOnlineStatus'
import { useNowPlaying, formatTime } from '../lib/epg'

const normalizeStreamUrl = (url = '') => {
  let normalized = url.replace(/&amp;/g, '&')
  // Upgrade insecure HTTP stream URLs to HTTPS only when the app itself is
  // served over HTTPS (e.g. Vercel), where the browser would block them as
  // Mixed Content. Over plain HTTP (local dev/LAN) keep the original URL -
  // many IPTV servers have broken or slow TLS and the forced upgrade makes
  // otherwise-working streams stall or fail.
  if (normalized.startsWith('http://') && window.location.protocol === 'https:') {
    normalized = 'https://' + normalized.slice(7)
  }
  return normalized
}

const buildQualityOptions = (levels = []) => {
  const byHeight = new Map()
  levels.forEach((level, index) => {
    if (!level?.height) return
    const current = byHeight.get(level.height)
    if (!current || level.bitrate > current.bitrate) {
      byHeight.set(level.height, {
        height: level.height,
        bitrate: level.bitrate || 0,
        levelIndex: index,
      })
    }
  })
  return Array.from(byHeight.values()).sort((a, b) => a.height - b.height)
}

const findLevelIndexByHeight = (levels, height) => {
  const matches = levels
    .map((level, index) => ({ ...level, levelIndex: index }))
    .filter((level) => level.height === height)
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))
  return matches[0]?.levelIndex ?? -1
}

// HLS config tuned for unreliable third-party IPTV servers: trade a few
// seconds of live latency for a deep buffer so jittery segment delivery
// doesn't stall playback.
const HLS_CONFIG = {
  // Live stream settings - lowLatencyMode chases the live edge with a tiny
  // buffer, which constantly rebuffers on slow IPTV origins. Keep a bigger
  // distance from the edge instead.
  liveDurationInfinity: true,
  lowLatencyMode: false,
  liveSyncDurationCount: 4,
  liveMaxLatencyDurationCount: 14,
  backBufferLength: 30,

  // Deep forward buffer to absorb slow/jittery segment downloads
  maxBufferLength: 60,
  maxMaxBufferLength: 120,
  maxBufferSize: 60 * 1000 * 1000, // 60 MB
  maxBufferHole: 0.5,

  // Worker & performance
  enableWorker: true,

  // ABR: start conservatively (~1 Mbps assumption) and be slow to switch up,
  // quick to switch down - fewer quality flip-flops, fewer stalls.
  startLevel: -1,
  abrEwmaDefaultEstimate: 1000000,
  abrBandWidthFactor: 0.8,
  abrBandWidthUpFactor: 0.6,

  // Aggressive but stable reconnect
  manifestLoadingMaxRetry: 6,
  manifestLoadingRetryDelay: 500,
  manifestLoadingMaxRetryTimeout: 8000,
  fragLoadingMaxRetry: 6,
  fragLoadingRetryDelay: 500,
  levelLoadingMaxRetry: 6,
  levelLoadingRetryDelay: 500,

  // Stall recovery
  nudgeMaxRetry: 5,
  nudgeOffset: 0.3,
  maxStarvationDelay: 6,
  maxLoadingDelay: 6,

  // Start from live edge
  startPosition: -1,
}

// How long a source may take to produce a playable manifest before the player
// moves on to the channel's next source (only when it has one).
const STARTUP_TIMEOUT_MS = 12000

export default function VideoPlayer({ channel, onNext, onPrevious, onNextInCategory, onTune, onBack, onExhausted }) {
  const isOnline = useOnlineStatus()
  const videoRef = useRef(null)
  const shellRef = useRef(null)
  const hlsRef = useRef(null)
  const reconnectRef = useRef(0)
  const hideTimerRef = useRef(null)
  const stallTimerRef = useRef(null)
  const mountedRef = useRef(true)
  // Called when every HLS source has failed; returns true if the parent takes
  // over (e.g. switches to the channel's YouTube stream). Kept in a ref so a
  // new callback identity does not restart the stream.
  const onExhaustedRef = useRef(onExhausted)
  useEffect(() => {
    onExhaustedRef.current = onExhausted
  }, [onExhausted])
  const settings = useTvStore((state) => state.settings)
  const updateSettings = useTvStore((state) => state.updateSettings)
  const markOffline = useTvStore((state) => state.markOffline)
  const markOnline = useTvStore((state) => state.markOnline)
  const selectedQualityRef = useRef(settings.streamQuality || 'auto')

  const [isPlaying, setIsPlaying] = useState(false)
  const [isMuted, setIsMuted] = useState(settings.muted)
  const [volume, setVolume] = useState(settings.volume)
  const [isLoading, setIsLoading] = useState(true)
  const [isBuffering, setIsBuffering] = useState(false)
  const [error, setError] = useState('')
  const [controlsVisible, setControlsVisible] = useState(true)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [qualityOptions, setQualityOptions] = useState([])
  const [selectedQuality, setSelectedQuality] = useState(settings.streamQuality || 'auto')
  const [activeQuality, setActiveQuality] = useState('auto')
  const [networkError, setNetworkError] = useState(false)
  const [digitBuffer, setDigitBuffer] = useState('')
  const digitTimerRef = useRef(null)
  const epg = useNowPlaying(channel?.name)

  // All URLs for this channel: primary first, then alternates from other sources
  const urls = useMemo(
    () => [channel?.url, ...(channel?.altUrls || [])].filter(Boolean).map(normalizeStreamUrl),
    [channel?.url, channel?.altUrls],
  )
  const [urlIndex, setUrlIndex] = useState(0)
  const urlIndexRef = useRef(0)

  // Reset source index when the channel changes (render-time derived-state reset)
  const [prevChannelId, setPrevChannelId] = useState(channel?.id)
  if (prevChannelId !== channel?.id) {
    setPrevChannelId(channel?.id)
    urlIndexRef.current = 0
    setUrlIndex(0)
  }

  /** Advance to the next alternate source URL. Returns false when exhausted. */
  const tryNextSource = useCallback(() => {
    if (urlIndexRef.current + 1 < urls.length) {
      urlIndexRef.current += 1
      setUrlIndex(urlIndexRef.current)
      return true
    }
    return false
  }, [urls.length])

  const streamUrl = urls[Math.min(urlIndex, urls.length - 1)] || ''

  const showControls = useCallback(() => {
    setControlsVisible(true)
    window.clearTimeout(hideTimerRef.current)
    hideTimerRef.current = window.setTimeout(() => setControlsVisible(false), 3000)
  }, [])

  const play = useCallback(async () => {
    const video = videoRef.current
    if (!video) return
    try {
      await video.play()
      if (mountedRef.current) {
        setIsPlaying(true)
        setError('')
        setNetworkError(false)
      }
    } catch (playError) {
      if (!mountedRef.current) return
      setIsPlaying(false)
      if (playError?.name !== 'AbortError') {
        setError('Playback was blocked. Press play to start the live stream.')
      }
    }
  }, [])

  const reconnect = useCallback(() => {
    if (!streamUrl) return
    reconnectRef.current = 0
    urlIndexRef.current = 0
    setUrlIndex(0)
    setError('')
    setNetworkError(false)
    setIsLoading(true)
    setIsBuffering(false)
    if (hlsRef.current) {
      hlsRef.current.destroy()
      hlsRef.current = null
    }
    setReloadKey((key) => key + 1)
  }, [streamUrl])

  // Main HLS effect
  useEffect(() => {
    const video = videoRef.current
    if (!video || !streamUrl) return undefined

    mountedRef.current = true
    reconnectRef.current = 0
    setError('')
    setNetworkError(false)
    setIsLoading(true)
    setIsBuffering(false)
    setIsPlaying(false)
    setQualityOptions([])
    setActiveQuality('auto')

    // Stall watchdog: if video is "playing" but currentTime stops advancing, force reload
    let lastTime = -1
    let stallCount = 0
    function startStallWatchdog() {
      window.clearInterval(stallTimerRef.current)
      stallTimerRef.current = window.setInterval(() => {
        const v = videoRef.current
        if (!v || v.paused || v.ended) return
        if (v.currentTime === lastTime) {
          stallCount++
          if (stallCount >= 3 && hlsRef.current) {
            // Nudge HLS to recover from frozen live stream
            hlsRef.current.startLoad()
          }
        } else {
          stallCount = 0
        }
        lastTime = v.currentTime
      }, 2000)
    }

    // Startup watchdog: a dead origin can sit in manifest retries for about a
    // minute before hls.js gives up. If this channel has another source, switch
    // to it after STARTUP_TIMEOUT_MS instead of leaving the viewer on a spinner.
    let started = false
    const startupTimer = window.setTimeout(() => {
      if (mountedRef.current && !started) tryNextSource()
    }, STARTUP_TIMEOUT_MS)

    const onWaiting = () => {
      if (mountedRef.current) setIsBuffering(true)
    }
    const onStalled = () => {
      if (mountedRef.current) setIsBuffering(true)
    }
    const onPlaying = () => {
      started = true
      if (!mountedRef.current) return
      setIsLoading(false)
      setIsBuffering(false)
      setIsPlaying(true)
      setError('')
      // Stream works - clear any session offline flag for this channel
      markOnline(channel?.id)
      startStallWatchdog()
    }
    const onPause = () => {
      if (mountedRef.current) setIsPlaying(false)
    }
    const onCanPlay = () => {
      started = true
      if (!mountedRef.current) return
      setIsLoading(false)
      if (settings.autoplay) play()
    }
    const onTimeUpdate = () => {
      // Clear buffering once time is actually moving
      if (mountedRef.current) setIsBuffering(false)
    }
    const onError = () => {
      if (!mountedRef.current) return
      if (tryNextSource()) return
      if (onExhaustedRef.current?.()) return
      setError('This stream is temporarily unavailable.')
      setIsLoading(false)
      setIsBuffering(false)
    }

    video.addEventListener('waiting', onWaiting)
    video.addEventListener('stalled', onStalled)
    video.addEventListener('playing', onPlaying)
    video.addEventListener('pause', onPause)
    video.addEventListener('canplay', onCanPlay)
    video.addEventListener('timeupdate', onTimeUpdate)
    video.addEventListener('error', onError)

    if (Hls.isSupported()) {
      const hls = new Hls(HLS_CONFIG)
      hlsRef.current = hls

      hls.loadSource(streamUrl)
      hls.attachMedia(video)

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        started = true
        if (!mountedRef.current) return
        const options = buildQualityOptions(hls.levels)
        setQualityOptions(options)

        const preferredQuality = selectedQualityRef.current
        if (preferredQuality === 'auto') {
          hls.currentLevel = -1
        } else {
          const targetHeight = Number(preferredQuality)
          const levelIndex = findLevelIndexByHeight(hls.levels, targetHeight)
          if (levelIndex >= 0) {
            hls.currentLevel = levelIndex
          } else {
            selectedQualityRef.current = 'auto'
            setSelectedQuality('auto')
            updateSettings({ streamQuality: 'auto' })
            hls.currentLevel = -1
          }
        }

        setIsLoading(false)
        if (settings.autoplay) play()
      })

      hls.on(Hls.Events.LEVEL_SWITCHED, (_, data) => {
        if (!mountedRef.current) return
        const height = hls.levels[data.level]?.height
        setActiveQuality(height ? String(height) : 'auto')
      })

      // Fragment buffered - stream is actively loading
      hls.on(Hls.Events.FRAG_BUFFERED, () => {
        if (mountedRef.current) setIsBuffering(false)
      })

      hls.on(Hls.Events.ERROR, (_, data) => {
        if (!mountedRef.current) return

        if (!data?.fatal) {
          // Non-fatal: log and skip
          return
        }

        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          setNetworkError(true)
          if (reconnectRef.current < 5) {
            reconnectRef.current++
            setIsBuffering(true)
            const delay = Math.min(500 * 2 ** (reconnectRef.current - 1), 8000)
            window.setTimeout(() => {
              if (hlsRef.current) hlsRef.current.startLoad()
            }, delay)
            return
          }
        }

        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && reconnectRef.current < 3) {
          reconnectRef.current++
          hls.recoverMediaError()
          return
        }

        // Silently fail over to an alternate source before surfacing an error
        if (tryNextSource()) return
        if (onExhaustedRef.current?.()) return

        setError('Live stream connection failed. Try reconnecting.')
        setIsLoading(false)
        setIsBuffering(false)
        // Remember the failure so channel cards show an "Offline" badge this session
        markOffline(channel?.id)
      })
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      // Safari native HLS
      video.src = streamUrl
      video.load()
    } else {
      setError('This browser cannot play HLS live streams.')
      setIsLoading(false)
    }

    return () => {
      mountedRef.current = false
      window.clearTimeout(startupTimer)
      window.clearTimeout(hideTimerRef.current)
      window.clearInterval(stallTimerRef.current)
      video.removeEventListener('waiting', onWaiting)
      video.removeEventListener('stalled', onStalled)
      video.removeEventListener('playing', onPlaying)
      video.removeEventListener('pause', onPause)
      video.removeEventListener('canplay', onCanPlay)
      video.removeEventListener('timeupdate', onTimeUpdate)
      video.removeEventListener('error', onError)
      if (hlsRef.current) {
        hlsRef.current.destroy()
        hlsRef.current = null
      }
      setQualityOptions([])
      video.removeAttribute('src')
      video.load()
    }
  }, [streamUrl, settings.autoplay, play, reloadKey, updateSettings, channel?.id, markOffline, markOnline, tryNextSource])

  // Sync volume/mute to video element and persist
  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    video.muted = isMuted
    video.volume = volume
    updateSettings({ muted: isMuted, volume })
  }, [isMuted, volume, updateSettings])

  // Fullscreen state sync
  useEffect(() => {
    const onFullscreenChange = () =>
      setIsFullscreen(Boolean(document.fullscreenElement || document.webkitFullscreenElement))
    document.addEventListener('fullscreenchange', onFullscreenChange)
    document.addEventListener('webkitfullscreenchange', onFullscreenChange)
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange)
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange)
    }
  }, [])

  // Remote-style quick tune: type a channel number, tunes after a short pause
  const handleDigit = useCallback(
    (digit) => {
      if (!onTune) return
      setDigitBuffer((buffer) => {
        const next = (buffer + digit).slice(0, 4)
        window.clearTimeout(digitTimerRef.current)
        digitTimerRef.current = window.setTimeout(() => {
          setDigitBuffer('')
          onTune(Number(next))
        }, 1200)
        return next
      })
    },
    [onTune],
  )

  useEffect(() => () => window.clearTimeout(digitTimerRef.current), [])

  // Keyboard shortcuts
  useEffect(() => {
    window.clearTimeout(hideTimerRef.current)
    hideTimerRef.current = window.setTimeout(() => setControlsVisible(false), 3000)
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
      if (/^[0-9]$/.test(event.key)) {
        handleDigit(event.key)
      }
      if (event.key === ' ') {
        event.preventDefault()
        isPlaying ? videoRef.current?.pause() : play()
      }
      if (event.key.toLowerCase() === 'f') {
        event.preventDefault()
        toggleFullscreen()
      }
      showControls()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isPlaying, onNext, onPrevious, play, showControls, handleDigit])

  const togglePlay = () => {
    showControls()
    if (isPlaying) {
      videoRef.current?.pause()
    } else {
      play()
    }
  }

  const [shareCopied, setShareCopied] = useState(false)

  const shareChannel = async () => {
    const url = `${window.location.origin}/live/${channel.id}`
    const payload = { title: `${channel.name} - SLStream`, text: `Watch ${channel.name} live on SLStream`, url }
    try {
      if (navigator.share) {
        await navigator.share(payload)
      } else {
        await navigator.clipboard.writeText(url)
        setShareCopied(true)
        setTimeout(() => setShareCopied(false), 2000)
      }
    } catch {
      // Share dismissed - nothing to do
    }
    showControls()
  }

  const pipSupported = typeof document !== 'undefined' && document.pictureInPictureEnabled

  const togglePictureInPicture = async () => {
    const video = videoRef.current
    if (!video) return
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture()
      } else {
        await video.requestPictureInPicture()
      }
    } catch {
      // Unsupported for this stream - ignore
    }
    showControls()
  }

  function toggleFullscreen() {
    const shell = shellRef.current
    if (!shell) return
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      ;(document.exitFullscreen || document.webkitExitFullscreen)?.call(document)
    } else if (shell.requestFullscreen) {
      shell.requestFullscreen()?.catch?.(() => {})
    } else if (shell.webkitRequestFullscreen) {
      // Older Safari / iPadOS
      shell.webkitRequestFullscreen()
    } else {
      // iPhone Safari cannot make an element fullscreen - only the video itself
      videoRef.current?.webkitEnterFullscreen?.()
    }
  }

  const onVolumeChange = (event) => {
    const nextVolume = Number(event.target.value)
    setVolume(nextVolume)
    setIsMuted(nextVolume === 0)
    showControls()
  }

  const onQualityChange = (event) => {
    const nextQuality = event.target.value
    const hls = hlsRef.current

    selectedQualityRef.current = nextQuality
    setSelectedQuality(nextQuality)
    updateSettings({ streamQuality: nextQuality })

    if (hls) {
      if (nextQuality === 'auto') {
        hls.currentLevel = -1
      } else {
        const levelIndex = findLevelIndexByHeight(hls.levels, Number(nextQuality))
        hls.currentLevel = levelIndex >= 0 ? levelIndex : -1
      }
    }

    showControls()
  }

  const visibleQualityOptions = qualityOptions.filter((quality) =>
    [240, 360, 480, 720, 1080].includes(quality.height),
  )
  const qualityChoices = visibleQualityOptions.length > 1 ? visibleQualityOptions : qualityOptions

  const showSpinner = isLoading || isBuffering
  const bufferingLabel = isLoading ? 'Loading live stream…' : networkError ? 'Reconnecting…' : 'Buffering…'

  return (
    <section
      ref={shellRef}
      onMouseMove={showControls}
      onFocus={showControls}
      className="relative min-h-screen overflow-hidden bg-black"
    >
      {/* ── Offline overlay ─────────────────────────────────────── */}
      {!isOnline && (
        <div className="animate-fade-in absolute inset-0 z-50 flex flex-col items-center justify-center gap-6 bg-black/90 px-6 text-center">
          <div className="flex h-24 w-24 items-center justify-center rounded-full bg-white/5 ring-1 ring-white/10">
            <WifiOff className="h-12 w-12 text-white/50" />
          </div>
          <div>
            <p className="text-2xl font-black text-white sm:text-3xl">No Internet Connection</p>
            <p className="mt-2 max-w-sm text-base text-white/50">
              Connect to the internet to watch live streams. The app will resume automatically.
            </p>
          </div>
        </div>
      )}

      <video
        ref={videoRef}
        playsInline
        autoPlay={settings.autoplay}
        muted={isMuted}
        className="h-screen w-full bg-black object-contain"
      />

      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black via-black/15 to-black/65" />

      {/* Quick-tune digit overlay */}
      {digitBuffer && (
        <div className="pointer-events-none absolute right-6 top-6 z-40 rounded-lg border border-white/15 bg-black/75 px-5 py-3 backdrop-blur tv:right-10 tv:top-10">
          <span className="font-mono text-4xl font-black tracking-widest text-white tv:text-6xl">{digitBuffer}</span>
          <span className="ml-2 text-xs font-bold uppercase tracking-widest text-white/40 tv:text-lg">CH</span>
        </div>
      )}

      {showSpinner && !error && (
        <div className="absolute inset-0 grid place-items-center bg-black/35">
          <div className="flex flex-col items-center gap-4">
            {/* Buffering spinner */}
            <div className="relative h-16 w-16 tv:h-24 tv:w-24">
              <svg className="absolute inset-0 h-full w-full animate-spin" viewBox="0 0 48 48" fill="none">
                <circle
                  cx="24" cy="24" r="20"
                  stroke="rgb(255 255 255 / 0.12)"
                  strokeWidth="4"
                />
                <circle
                  cx="24" cy="24" r="20"
                  stroke="rgb(229 9 20)"
                  strokeWidth="4"
                  strokeLinecap="round"
                  strokeDasharray="62.83"
                  strokeDashoffset="47"
                />
              </svg>
              {networkError
                ? <Wifi className="absolute inset-0 m-auto h-6 w-6 text-[#e50914] tv:h-9 tv:w-9" />
                : <Play className="absolute inset-0 m-auto h-6 w-6 fill-[#e50914] text-[#e50914] tv:h-9 tv:w-9" />
              }
            </div>
            <div className="text-center">
              <p className="text-base font-semibold text-white tv:text-2xl">{bufferingLabel}</p>
              {networkError && (
                <p className="mt-1 text-sm text-white/55 tv:text-lg">Checking connection…</p>
              )}
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="absolute inset-0 grid place-items-center bg-black/60 px-4">
          <div className="max-w-xl rounded-card border border-red-300/30 bg-red-950/35 p-6 text-center shadow-2xl backdrop-blur-2xl tv:max-w-3xl tv:p-10">
            <AlertTriangle className="mx-auto h-12 w-12 text-red-300 tv:h-20 tv:w-20" />
            <p className="mt-4 text-xl font-black tv:text-4xl">{error}</p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              {onNextInCategory && (
                <button
                  type="button"
                  onClick={onNextInCategory}
                  className="inline-flex min-h-12 items-center gap-2 rounded-full bg-[#e50914] px-5 font-bold text-white transition hover:bg-[#f6121d] focus:outline-none focus:ring-4 focus:ring-[#e50914]/50 tv:min-h-16 tv:px-8 tv:text-2xl"
                >
                  <SkipForward className="h-5 w-5 tv:h-8 tv:w-8" />
                  Try next in {channel.category}
                </button>
              )}
              <button
                type="button"
                onClick={reconnect}
                className="inline-flex min-h-12 items-center gap-2 rounded-full border border-white/15 bg-white/10 px-5 font-bold text-white transition hover:bg-white/20 focus:outline-none focus:ring-4 focus:ring-[#e50914]/50 tv:min-h-16 tv:px-8 tv:text-2xl"
              >
                <RotateCcw className="h-5 w-5 tv:h-8 tv:w-8" />
                Reconnect
              </button>
            </div>
          </div>
        </div>
      )}

      {onBack && (
        <div
          className={[
            'absolute left-4 top-4 z-30 transition-all duration-200 tv:left-8 tv:top-8',
            controlsVisible ? 'translate-y-0 opacity-100' : 'pointer-events-none -translate-y-4 opacity-0',
          ].join(' ')}
        >
          <button
            type="button"
            onClick={onBack}
            aria-label="Go back"
            className="inline-flex h-12 items-center gap-2 rounded-full border border-white/10 bg-black/45 px-4 font-bold text-white backdrop-blur-2xl transition hover:bg-white/15 focus:outline-none focus:ring-4 focus:ring-[#e50914]/60 tv:h-20 tv:px-8 tv:text-3xl"
          >
            <ArrowLeft className="h-5 w-5 tv:h-9 tv:w-9" />
            <span className="hidden sm:inline">Back</span>
          </button>
        </div>
      )}

      <div
        className={[
          'absolute inset-x-0 bottom-0 z-20 p-4 transition-all duration-200 sm:p-6 tv:p-10',
          controlsVisible ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-4 opacity-0',
        ].join(' ')}
      >
        <div className="rounded-card border border-white/10 bg-black/45 p-4 shadow-2xl backdrop-blur-2xl tv:p-7">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex min-w-0 items-center gap-4">
              <img
                src={channel.logo}
                alt={`${channel.name} logo`}
                className="h-14 w-14 rounded-2xl border border-white/10 bg-white/10 object-contain p-2 tv:h-24 tv:w-24"
                onError={(event) => {
                  event.currentTarget.style.display = 'none'
                }}
              />
              <div className="min-w-0">
                <div className="mb-2 inline-flex items-center gap-2 rounded-full bg-red-500/20 px-3 py-1 text-xs font-black uppercase tracking-[0.18em] text-red-100 tv:text-base">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-red-400" />
                  Live
                </div>
                <h1 className="truncate text-xl font-black sm:text-3xl tv:text-5xl">{channel.name}</h1>
                <p className="mt-1 text-sm font-semibold uppercase tracking-[0.18em] text-white/50 tv:text-xl">{channel.category}</p>
                {epg?.now && (
                  <p className="mt-1 truncate text-sm font-semibold text-white/70 tv:text-xl">
                    <span className="text-[#e50914]">Now:</span> {epg.now.t}
                    <span className="text-white/40"> · until {formatTime(epg.now.e)}</span>
                    {epg.next && (
                      <span className="hidden text-white/40 sm:inline"> · Next: {epg.next.t}</span>
                    )}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              <button type="button" aria-label="Previous channel" onClick={onPrevious} className="player-button">
                <SkipBack />
              </button>
              <button type="button" aria-label={isPlaying ? 'Pause' : 'Play'} onClick={togglePlay} className="player-button primary">
                {isPlaying ? <Pause /> : <Play className="fill-current" />}
              </button>
              <button type="button" aria-label="Next channel" onClick={onNext} className="player-button">
                <SkipForward />
              </button>
              <button type="button" aria-label={isMuted ? 'Unmute' : 'Mute'} onClick={() => setIsMuted((value) => !value)} className="player-button">
                {isMuted || volume === 0 ? <VolumeX /> : volume > 0.55 ? <Volume2 /> : <Volume1 />}
              </button>
              <input
                type="range"
                min="0"
                max="1"
                step="0.01"
                value={isMuted ? 0 : volume}
                onChange={onVolumeChange}
                className="h-12 w-28 accent-[#e50914] tv:w-48"
                aria-label="Volume"
              />
              {qualityChoices.length > 1 && (
                <label className="quality-select-wrap">
                  <Settings2 className="h-4 w-4 text-[#e50914] tv:h-7 tv:w-7" />
                  <span className="sr-only">HLS quality</span>
                  <select
                    value={selectedQuality}
                    onChange={onQualityChange}
                    onFocus={showControls}
                    aria-label={`Quality selector. Current stream quality ${selectedQuality === 'auto' ? `Auto${activeQuality !== 'auto' ? `, ${activeQuality}p active` : ''}` : `${selectedQuality}p`}`}
                    className="quality-select"
                  >
                    <option value="auto">Auto{activeQuality !== 'auto' ? ` (${activeQuality}p)` : ''}</option>
                    {qualityChoices.map((quality) => (
                      <option key={quality.height} value={quality.height}>
                        {quality.height}p
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <FavoriteButton channel={channel} />
              <button
                type="button"
                aria-label="Share channel link"
                title={shareCopied ? 'Link copied!' : 'Share'}
                onClick={shareChannel}
                className="player-button"
              >
                {shareCopied ? <Check /> : <Share2 />}
              </button>
              {pipSupported && (
                <button
                  type="button"
                  aria-label="Picture in picture"
                  title="Picture in picture"
                  onClick={togglePictureInPicture}
                  className="player-button"
                >
                  <PictureInPicture2 />
                </button>
              )}
              <button type="button" aria-label="Fullscreen" onClick={toggleFullscreen} className="player-button">
                {isFullscreen ? <Minimize /> : <Maximize />}
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
