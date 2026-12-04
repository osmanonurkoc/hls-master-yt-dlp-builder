# HLS Master & yt-dlp Builder

A lightweight, zero-dependency Manifest V3 browser extension for Chrome and Firefox that passively captures HLS Master playlists (`#EXTM3U`), separate audio renditions, and external subtitles (`.vtt` / `.srt`), then generates ready-to-run, rate-limit-safe `yt-dlp` and `ffmpeg` commands.

## Why This Exists

Many streaming players hide playlist endpoints behind generic script URLs (such as `.php` endpoints), split video and multi-language audio into separate HLS playlists, and aggressively rate-limit small audio segments with `HTTP 429` or block standard CLI HTTP clients behind WAF rules.

This extension inspects network responses already loaded by the browser—without issuing extra requests—to separate Master M3U8 playlists from single-track media playlists, preserve the exact `Referer` and `Origin` headers, and build clean terminal commands that avoid rate limits.

## Features

- **Passive M3U8 & Subtitle Sniffing:** Hooks `fetch`, `XMLHttpRequest`, `webRequest`, and DOM `<track>` elements across main pages and embedded iframes.
- **Master vs. Media Detection:** Identifies Master M3U8 playlists even when served without a `.m3u8` extension and parses `#EXT-X-MEDIA` audio and subtitle tracks.
- **Split-Rate Pipeline (429 Protection):** Downloads video at a higher rate limit (default `5M`) and small-fragment multi-audio streams at a lower rate limit (default `250K`), with exponential retry backoff (`--retry-sleep fragment:exp=3:30`).
- **Full & Per-Track Commands:** Copy a single chained command for the entire download + `ffmpeg` remux, or grab standalone commands for **Video Only**, **All Audio**, individual audio languages, individual subtitles, or **Merge Local** for recovery.
- **WAF-Friendly External Subtitles:** Supports saving captured VTT/SRT subtitles directly from browser memory (**Save**), or fetching them in the CLI using `yt-dlp --impersonate chrome` while filtering out HTML block pages and storyboard/thumbnail VTT files.
- **Multi-Shell Output:** Generates properly quoted one-line commands for **PowerShell 7**, **PowerShell 5.1**, and **Bash / Zsh**.
- **Clean MKV Remuxing:** Merges video, all audio tracks, and external subtitles losslessly into `.mkv` with subtitle disposition set to off (`-disposition:s 0`) so default audio playback stays uncluttered.
- **Cross-Browser MV3:** Shared codebase for Chromium-based browsers and Firefox (128+).

## Requirements

- [yt-dlp](https://github.com/yt-dlp/yt-dlp) available in your `PATH`
  - Install on Windows via Winget:

    ```powershell
    winget install -e --id yt-dlp.yt-dlp
    ```

  - For `--impersonate chrome` support, use an official `yt-dlp` binary with `curl_cffi` bundled (or install via `pip install -U "yt-dlp[curl-cffi]"`).
- [ffmpeg](https://ffmpeg.org/) available in your `PATH` (for remuxing video, multi-audio, and subtitles into MKV).

## Installation

Download the package for your browser from the [Releases](https://github.com/osmanonurkoc/hls-master-yt-dlp-builder/releases) page.

### Chrome / Edge / Brave (Chromium)

1. Download and extract the Chrome `.zip` archive from [Releases](https://github.com/osmanonurkoc/hls-master-yt-dlp-builder/releases).
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder.
4. *(Optional)* Open **Details** and enable **Allow in Incognito** if you use private browsing.

### Firefox (128+)

1. Download the signed `.xpi` file from [Releases](https://github.com/osmanonurkoc/hls-master-yt-dlp-builder/releases).
2. Drag and drop the `.xpi` file into Firefox, or open `about:addons`, click the gear icon, and choose **Install Add-on From File...**.
3. Confirm the installation prompt.

> **Important (Firefox MV3 Permissions):** Firefox does not grant `<all_urls>` host permissions automatically for Manifest V3 extensions. After installing, open the extension popup and click **Grant Access** (or enable **Access your data for all websites** under `about:addons` → **Permissions**), then reload the video tab.

## Usage

1. Open a page with an HLS video player and start playback.
   - If the site loads subtitles on demand, toggle subtitles in the player so the extension captures them.
2. Wait for the green **`M`** badge on the extension icon (indicating a Master M3U8 playlist was captured).
3. Open the popup and adjust settings if needed:
   - **Filename & Shell:** Pre-filled from the tab title; choose `PowerShell 7`, `PowerShell 5.1`, or `Bash / Zsh`.
   - **Video / Audio Rate & Sleep:** Tune download speed limits to match the server's rate-limit threshold.
   - **Impersonate Chrome:** Uses `--impersonate chrome` for streams and external subtitles.
4. Check any captured **External Subtitles** you want included, then click **Copy Full Command** and paste it into your terminal.

### Partial / Recovery Downloads

If a long download fails partway through or you only want a specific track:
- Use **Video Only** or **All Audio** to download parts independently.
- Use **Copy Cmd** under **Individual Tracks** to fetch a single audio language or embedded subtitle track.
- Use **Save** or **Copy Cmd** on an external subtitle row to grab it separately.
- Once the local files are in the same folder, click **Merge Local** to copy the `ffmpeg` remux command.

## Project Structure

Both browsers share the same source files; only the manifest differs:

```text
.
├── background.js         # webRequest header cache & per-tab session storage
├── bridge.js             # Relays captured data from MAIN world to background
├── hook.js               # Passive fetch, XHR, and <track> inspector (MAIN world)
├── popup.html            # Extension popup markup
├── popup.css             # Catppuccin-inspired dark UI styles
├── popup.js              # Command builder, track controls, and settings
├── icons/                # 16, 48, and 128 px icons
├── manifest.chrome.json  # Chromium MV3 manifest (service_worker)
└── manifest.firefox.json # Firefox MV3 manifest (background.scripts + gecko)
```

## Privacy

This extension runs locally in your browser. Captured stream metadata is kept only in temporary per-tab session storage (`storage.session`) and cleared automatically when you navigate away or close the tab. No analytics, tracking, or external servers are used.

## Disclaimer

This tool is intended for downloading and archiving media you have the right to access. Respect content creators' rights and the terms of service of the websites you visit.

## Author

Developed by **Osman Onur Koç** — [osmanonurkoc.com](https://osmanonurkoc.com)

## License

MIT License — see [LICENSE](LICENSE) for details.
