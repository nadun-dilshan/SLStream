# 📺 SLStream

**Live at [slstream.nadun.me](https://slstream.nadun.me)**

A live TV web app for Sri Lankan and international channels, built with **React** and **Tailwind CSS**. It runs on phones, tablets, desktops and smart TVs, and can be installed as a PWA.

---

## ✨ Features

### 🎬 Playback
- HLS (.m3u8) playback through hls.js, with native HLS on Safari
- Automatic failover: a channel can have several sources, and the player moves to the next one when a source fails or does not start within 12 seconds
- Channels can also be an official YouTube live stream, played through the YouTube embed
- Auto or manual quality selection, picture-in-picture, fullscreen, share link
- "Now" and "Next" programme info for channels that have guide data

### 📡 Browsing
- Netflix-style rows per category, with Sri Lankan channels first
- Search with light typo tolerance ("sirsa" finds "Sirasa TV")
- My List (favorites) and Continue Watching, stored in localStorage
- Channel numbers, with remote-style number tuning in the player
- Channels with no working source are hidden while browsing. Turn on "Show offline channels" in Settings to list them. Search always finds them, ranked last
- 18+ channels stay locked until enabled in Settings

### 📱 Devices
- Mobile: touch UI with bottom navigation
- Desktop: keyboard shortcuts
- Smart TV: arrow-key (remote) navigation, large focus states, a `tv:` layout for 1800px+ screens
- Installable PWA with an offline app shell
- UI in English, Sinhala and Tamil

---

## 🚀 Tech Stack

- React 19 + Vite 8
- Tailwind CSS 4
- React Router 7
- hls.js
- Zustand (persisted to localStorage)
- lucide-react icons
- vite-plugin-pwa (Workbox)
- react-helmet-async

---

## ⚙️ Getting Started

```bash
git clone <your-repo-url>
cd SLStream
npm install
npm run dev
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the dev server |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Serve the production build locally |
| `npm run lint` | Run ESLint |

Needs Node 22 or newer (the scripts use the built-in `fetch`).

---

## 📂 Project Structure

```
src/
├── app/routes.jsx            Route table (pages are lazy-loaded)
├── pages/                    Home, Player, Category, Search, Favorites, Settings, NotFound
├── components/
│   ├── VideoPlayer.jsx       HLS player: failover, quality, keyboard shortcuts
│   ├── YouTubePlayer.jsx     Player for YouTube-live channels
│   ├── ChannelCard.jsx       Channel tile (Live / Offline / 18+ badges)
│   ├── ChannelRow.jsx        Horizontal row
│   └── ChannelGrid.jsx       Grid
├── store/tvStore.js          Favorites, recently watched, settings
├── hooks/                    Arrow-key navigation, online status
└── lib/
    ├── multipleChannelData.js  The channel catalog (edit this to add channels)
    ├── allChannels.js          Builds the channel list: merges duplicates, applies health data
    ├── streamStatus.json       Written nightly: dead streams
    ├── syncedStreams.json      Written nightly: extra sources from iptv-org
    ├── visibility.js           Which channels are shown while browsing
    ├── searchChannels.js       Search ranking
    ├── epg.js                  "Now / Next" guide client
    └── i18n.js                 UI strings (en, si, ta)

scripts/
├── check-streams.mjs         Nightly stream health check
├── sync-streams.mjs          Nightly sync of extra sources from iptv-org
├── fetch-epg.mjs             Nightly TV guide fetch
└── lib/probe.mjs             Shared stream probing

public/epg.json               Written nightly: guide data
```

---

## 📺 Adding Channels

Channels live in `src/lib/multipleChannelData.js`, grouped into sources. Add an entry to a source's `data` array:

```js
{
  "title": "Example TV (720p)",
  "tvgId": "ExampleTV.lk@SD",       // iptv-org channel id, if it has one
  "tvgName": "Example TV",          // display name
  "tvgLogo": "https://example.com/logo.png",
  "groupTitle": "News",             // category
  "url": "https://example.com/live/master.m3u8"
}
```

For a channel that broadcasts through a YouTube live stream, give the YouTube channel id instead of (or as well as) a URL:

```js
{ "title": "Example TV", "tvgName": "Example TV", "groupTitle": "News", "youtube": "UCxxxxxxxxxxxxxxxxxxxxxx" }
```

Things to know:

- Entries with the same name are merged into one channel, and their URLs become failover sources. Quality suffixes such as `(720p)` are ignored when comparing names.
- A stream must be HTTPS and must allow cross-origin requests (CORS), otherwise browsers cannot play it on the live site.
- A YouTube channel only works while it is actually streaming live, so use it for channels that stream around the clock.

---

## 🌙 Nightly Automation

The GitHub Action in `.github/workflows/stream-check.yml` runs every night at 03:00 Sri Lanka time, commits its results, and so triggers a fresh deploy.

| Script | Writes | Purpose |
| --- | --- | --- |
| `scripts/sync-streams.mjs` | `src/lib/syncedStreams.json` | For channels that came from the public [iptv-org](https://github.com/iptv-org/iptv) index, finds the streams the index currently lists, keeps those a browser can play, and adds them as failover sources |
| `scripts/check-streams.mjs` | `src/lib/streamStatus.json` | Probes every stream. Records dead URLs, streams that only work over plain HTTP, and YouTube channels that are not live |
| `scripts/fetch-epg.mjs` | `public/epg.json` | Downloads XMLTV guides and keeps the programmes for channels in the catalog |

Each script can be run by hand with `node scripts/<name>.mjs`. The health check and the sync keep their previous output when the network looks broken, instead of marking everything dead.

The health check runs from GitHub's servers, so a stream that is only reachable from Sri Lanka can be reported dead by mistake. "Show offline channels" in Settings brings such channels back.

---

## ⌨️ Keyboard Controls

In the player:

```
Space        Play / Pause
F            Fullscreen
Arrow Up     Previous channel
Arrow Down   Next channel
0-9          Type a channel number to tune
```

Next and previous skip channels that are offline or locked.

Everywhere else:

```
Arrow keys   Move focus (works with a TV remote)
Enter        Open
/            Jump to search
```

---

## 🌐 Deployment

The site deploys to Vercel. `vercel.json` sends all routes to `index.html` (single-page app) and gives the hashed files in `/assets` a one-year cache lifetime.

The build keeps the channel catalog in its own chunk, so the nightly data commit only invalidates that file for returning visitors.

---

## 📌 Ideas

- Cloud sync for favorites
- Chromecast support
- Multi-audio support
- A full TV guide page

---

## 📄 License

This project is for personal and educational use only.

SLStream does not host any content. Make sure you have the right to stream any channel you add.
