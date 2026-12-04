(() => {
  if (window.__ytdlpHlsSnifferLoaded) return;
  window.__ytdlpHlsSnifferLoaded = true;

  const SKIP_EXT = /\.(jpg|jpeg|png|webp|gif|svg|ico|woff2?|ttf|eot|css|js|ts|m4s|mp4|webm|mp3|aac)(\?|$)/i;
  const INTERESTING_URL = /(m3u8|nm\.php|nsub\.php|sub|caption|master|playlist|manifest|\.(vtt|srt))(\?|$|&)/i;
  const INTERESTING_CT = /(mpegurl|text\/vtt|x-subrip)/i;
  const SRT_PATTERN = /^\uFEFF?\s*\d+\r?\n\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[,.]\d{3}/;
  const THUMB_VTT_PATTERN = /\.(jpg|jpeg|png|webp)(\?[^\s]*)?#xywh=/i;
  const MAX_READ_BYTES = 512 * 1024;
  const MAX_SUB_STORE_CHARS = 300 * 1024;
  const seenTrackKeys = new Set();

  function toAbsUrl(raw, base = location.href) {
    try {
      return new URL(raw, base).href;
    } catch {
      return String(raw || "");
    }
  }

  function shouldInspect(url, contentType) {
    if (INTERESTING_CT.test(contentType || "")) return true;
    if (SKIP_EXT.test(url)) return false;
    if (INTERESTING_URL.test(url)) return true;
    return /text\/plain|application\/octet-stream/i.test(contentType || "");
  }

  function parseExtAttrs(line) {
    const attrs = {};
    const regex = /([A-Z0-9-]+)=("([^"]*)"|([^,]*))/g;
    let m;
    while ((m = regex.exec(line)) !== null) {
      attrs[m[1]] = m[3] !== undefined ? m[3] : m[4];
    }
    return attrs;
  }

  function emitPayload(payload) {
    window.postMessage(
      {
        source: "YTDLP_HLS_SNIFFER",
        payload
      },
      "*"
    );
  }

  function emitSubtitle(rawUrl, options = {}) {
    if (!rawUrl || /^data:|^blob:/i.test(rawUrl)) return;
    const url = toAbsUrl(rawUrl);
    if (!url) return;

    const content = typeof options.content === "string" ? options.content : "";
    const hasContent = content.length > 0;
    const dedupKey = `${url}|${hasContent ? "1" : "0"}|${options.label || ""}`;
    if (seenTrackKeys.has(dedupKey)) return;
    seenTrackKeys.add(dedupKey);

    const subFormat =
      options.subFormat ||
      (SRT_PATTERN.test(content) || /\.srt(\?|$)/i.test(url) ? "srt" : "vtt");

    emitPayload({
      url,
      kind: "subtitle",
      subFormat,
      label: options.label || "",
      lang: options.lang || "",
      content: content.length <= MAX_SUB_STORE_CHARS ? content : "",
      audioTracks: [],
      subTracks: [],
      variants: 0,
      frameUrl: location.href,
      origin: location.origin,
      userAgent: navigator.userAgent
    });
  }

  function analyzeAndEmit(rawUrl, text, contentType) {
    if (!text || typeof text !== "string") return;
    const url = toAbsUrl(rawUrl);
    const trimmed = text.replace(/^\uFEFF/, "").trimStart();

    if (trimmed.startsWith("#EXTM3U")) {
      const isMaster = /#EXT-X-STREAM-INF|#EXT-X-MEDIA:/i.test(trimmed);
      const audioTracks = [];
      const subTracks = [];
      const lines = trimmed.split(/\r?\n/);

      for (const line of lines) {
        if (line.startsWith("#EXT-X-MEDIA:")) {
          const a = parseExtAttrs(line.slice(13));
          if (a.TYPE === "AUDIO") {
            audioTracks.push({
              groupId: a["GROUP-ID"] || "",
              name: a.NAME || a.LANGUAGE || "Unnamed Audio",
              lang: a.LANGUAGE || "",
              isDefault: a.DEFAULT === "YES",
              uri: a.URI ? toAbsUrl(a.URI, url) : ""
            });
          } else if (a.TYPE === "SUBTITLES") {
            subTracks.push({
              groupId: a["GROUP-ID"] || "",
              name: a.NAME || a.LANGUAGE || "Subtitle",
              lang: a.LANGUAGE || "",
              isDefault: a.DEFAULT === "YES",
              uri: a.URI ? toAbsUrl(a.URI, url) : ""
            });
          }
        }
      }

      const variants = (trimmed.match(/#EXT-X-STREAM-INF/g) || []).length;

      emitPayload({
        url,
        kind: isMaster ? "master" : "media",
        audioTracks,
        subTracks,
        variants,
        frameUrl: location.href,
        origin: location.origin,
        userAgent: navigator.userAgent
      });
      return;
    }

    const isVtt = trimmed.startsWith("WEBVTT");
    const isSrt = SRT_PATTERN.test(trimmed);

    if (isVtt && THUMB_VTT_PATTERN.test(trimmed.slice(0, 2000))) {
      return;
    }

    if (
      isVtt ||
      isSrt ||
      /\.(vtt|srt)(\?|$)/i.test(url) ||
      /text\/vtt|x-subrip/i.test(contentType || "")
    ) {
      if (/^<(!doctype|html)/i.test(trimmed)) return;
      emitSubtitle(url, {
        subFormat: isSrt || /\.srt(\?|$)/i.test(url) ? "srt" : "vtt",
        content: text
      });
    }
  }

  function scanTracks(root) {
    if (!root || !root.querySelectorAll) return;
    const tracks = root.querySelectorAll("track[src]");
    for (const track of tracks) {
      const kind = (track.getAttribute("kind") || "").toLowerCase();
      if (!kind || kind === "subtitles" || kind === "captions") {
        emitSubtitle(track.src || track.getAttribute("src"), {
          label: track.label || track.getAttribute("label") || "",
          lang: track.srclang || track.getAttribute("srclang") || ""
        });
      }
    }
  }

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const response = await origFetch.apply(this, args);
    try {
      if (response && response.ok && response.type !== "opaque") {
        const input = args[0];
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
            ? input.href
            : input?.url || response.url || "";
        const ct = response.headers.get("content-type") || "";
        const cl = Number(response.headers.get("content-length") || "0");

        if ((cl === 0 || cl <= MAX_READ_BYTES) && shouldInspect(url, ct)) {
          response
            .clone()
            .text()
            .then((txt) => analyzeAndEmit(response.url || url, txt, ct))
            .catch(() => {});
        }
      }
    } catch {}
    return response;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__snifferUrl = toAbsUrl(url);
    return origOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener("load", function () {
      try {
        if (this.status < 200 || this.status >= 400) return;
        const url = this.responseURL || this.__snifferUrl || "";
        const ct = this.getResponseHeader("content-type") || "";
        if (!shouldInspect(url, ct)) return;

        if (!this.responseType || this.responseType === "text") {
          if (this.responseText && this.responseText.length <= MAX_READ_BYTES) {
            analyzeAndEmit(url, this.responseText, ct);
          }
        } else if (
          this.responseType === "arraybuffer" &&
          this.response &&
          this.response.byteLength <= MAX_READ_BYTES
        ) {
          const txt = new TextDecoder("utf-8", { fatal: false }).decode(this.response);
          analyzeAndEmit(url, txt, ct);
        }
      } catch {}
    });
    return origSend.apply(this, args);
  };

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.tagName === "TRACK") {
          const kind = (node.getAttribute("kind") || "").toLowerCase();
          if (!kind || kind === "subtitles" || kind === "captions") {
            emitSubtitle(node.src || node.getAttribute("src"), {
              label: node.label || node.getAttribute("label") || "",
              lang: node.srclang || node.getAttribute("srclang") || ""
            });
          }
        } else {
          scanTracks(node);
        }
      }
    }
  });

  if (document.documentElement) {
    observer.observe(document.documentElement, { childList: true, subtree: true });
    scanTracks(document);
  } else {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        if (document.documentElement) {
          observer.observe(document.documentElement, { childList: true, subtree: true });
        }
        scanTracks(document);
      },
      { once: true }
    );
  }
})();
