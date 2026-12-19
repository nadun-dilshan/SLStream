/**
 * Shared stream probing for the nightly scripts.
 *
 * A stream counts as alive only when the server answers 2xx AND the body is
 * an HLS playlist - many dead streams answer 200 with an HTML error or a
 * parking page.
 */

const TIMEOUT_MS = 10000
const RETRY_DELAY_MS = 2000
const USER_AGENT = 'Mozilla/5.0 (SLStream health check)'

/** The site the streams are played from - used for the CORS check. */
export const SITE_ORIGIN = 'https://slstream.nadun.me'

/**
 * One attempt. "retry" is set for failures that are often transient
 * (timeouts, connection resets, 5xx).
 */
async function attempt(url, origin) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    // GET (not HEAD) - many HLS origins reject HEAD.
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'user-agent': USER_AGENT, ...(origin ? { origin } : {}) },
    })
    if (!res.ok) {
      res.body?.cancel?.().catch(() => {})
      return { ok: false, cors: false, retry: res.status >= 500 || res.status === 429 }
    }
    // Only the first chunk is needed to recognise a playlist
    const reader = res.body?.getReader()
    const { value } = reader ? await reader.read() : {}
    reader?.cancel().catch(() => {})
    const head = value ? new TextDecoder().decode(value.subarray(0, 2048)) : ''
    const allowed = res.headers.get('access-control-allow-origin') || ''
    return {
      ok: head.includes('#EXTM3U'),
      // hls.js loads playlists with fetch/XHR, so the server must allow our origin
      cors: allowed.includes('*') || (Boolean(origin) && allowed.includes(origin)),
      retry: false,
    }
  } catch {
    return { ok: false, cors: false, retry: true }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Probe a playlist URL. A stream is only reported dead after a second try -
 * one blip is not an outage.
 *
 * Pass `origin` to send an Origin header, which is what a browser does and
 * what makes servers reveal whether they allow cross-site playback.
 *
 * @returns {Promise<{ ok: boolean, cors: boolean }>}
 */
export async function probePlaylist(url, { origin } = {}) {
  let result = await attempt(url, origin)
  if (!result.ok && result.retry) {
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS))
    result = await attempt(url, origin)
  }
  return { ok: result.ok, cors: result.cors }
}

/**
 * Is a YouTube channel streaming live right now?
 * Returns true / false, or null when the answer cannot be trusted (network
 * error, consent wall, bot check) - callers must treat null as "unknown".
 */
export async function youtubeIsLive(channelId) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    const res = await fetch(`https://www.youtube.com/channel/${channelId}/live`, {
      signal: controller.signal,
      headers: {
        'user-agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        'accept-language': 'en-US,en',
      },
    })
    if (!res.ok) return null
    const html = await res.text()
    // While live, /live serves the stream's watch page. YouTube sends more than
    // one variant of that page, so accept either live marker.
    const onWatchPage = html.includes('<link rel="canonical" href="https://www.youtube.com/watch?v=')
    if (html.includes('"isLiveNow":true') || (onWatchPage && html.includes('"isLive":true'))) return true
    // With no live stream, /live serves the plain channel page
    if (html.includes(`<link rel="canonical" href="https://www.youtube.com/channel/${channelId}"`)) return false
    return null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** Run `worker` over `items` with a fixed number of concurrent slots. */
export async function mapPool(items, concurrency, worker, onProgress) {
  const results = new Array(items.length)
  let next = 0
  let done = 0
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        results[i] = await worker(items[i], i)
        done++
        onProgress?.(done, items.length)
      }
    }),
  )
  return results
}
