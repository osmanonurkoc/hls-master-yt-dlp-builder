const DEFAULT_SETTINGS = {
  shell: "ps7",
  videoRate: "5M",
  audioRate: "250K",
  sleep: "1.5",
  multiAudio: true,
  embedSubs: true,
  impersonate: true
};

let activeTab = null;
let items = [];
const selectedSubs = new Set();
let toastTimer = null;

function quoteArg(str, shell) {
  const s = String(str || "");
  if (shell === "bash") {
    return `'${s.replace(/'/g, "'\\''")}'`;
  }
  return `'${s.replace(/'/g, "''")}'`;
}

function sanitizeFilename(name) {
  return (
    (name || "video")
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 90) || "video"
  );
}

function sanitizeTrackSlug(value, fallback) {
  const cleaned = String(value || "")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "")
    .replace(/\s+/g, "_")
    .trim()
    .slice(0, 32);
  return cleaned || fallback;
}

function sanitizeRate(value, fallback) {
  const cleaned = String(value || "").trim().replace(/[^0-9.kmgKMG]/g, "");
  return cleaned || fallback;
}

function showToast(message) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.style.display = "block";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.style.display = "none";
  }, 1800);
}

function getSettingsFromUI() {
  return {
    shell: document.getElementById("shell").value,
    videoRate: sanitizeRate(document.getElementById("videoRate").value, DEFAULT_SETTINGS.videoRate),
    audioRate: sanitizeRate(document.getElementById("audioRate").value, DEFAULT_SETTINGS.audioRate),
    sleep: document.getElementById("sleep").value || DEFAULT_SETTINGS.sleep,
    multiAudio: document.getElementById("multiAudio").checked,
    embedSubs: document.getElementById("embedSubs").checked,
    impersonate: document.getElementById("impersonate").checked
  };
}

function saveSettings() {
  chrome.storage.local.set({ settings: getSettingsFromUI() });
}

async function loadSettings() {
  const stored = await chrome.storage.local.get("settings");
  const s = { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
  document.getElementById("shell").value = s.shell;
  document.getElementById("videoRate").value = s.videoRate;
  document.getElementById("audioRate").value = s.audioRate;
  document.getElementById("sleep").value = s.sleep;
  document.getElementById("multiAudio").checked = s.multiAudio;
  document.getElementById("embedSubs").checked = s.embedSubs;
  document.getElementById("impersonate").checked = s.impersonate;
}

function getBaseRetryArgs(s) {
  return [
    "-N 1",
    `--sleep-requests ${s.sleep}`,
    "--retry-sleep fragment:exp=3:30",
    "--retries infinite",
    "--fragment-retries infinite"
  ];
}

function getHeaderArgs(item, s, refArgOverride = null) {
  const q = (v) => quoteArg(v, s.shell);
  const args = [];
  if (s.impersonate) {
    args.push("--impersonate", "chrome");
  } else if (item.userAgent) {
    args.push("--user-agent", q(item.userAgent));
  }
  if (item.referer) {
    args.push("--referer", refArgOverride || q(item.referer));
  }
  if (item.origin) {
    args.push("--add-header", q(`Origin:${item.origin}`));
  }
  return args;
}

function getPrimaryStream() {
  return (
    items
      .filter((i) => i.kind !== "subtitle")
      .sort((a, b) => {
        const rank = { master: 0, unknown_m3u8: 1, media: 2 };
        return (rank[a.kind] ?? 3) - (rank[b.kind] ?? 3) || b.ts - a.ts;
      })[0] || null
  );
}

function triggerBlobDownload(text, filename) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
}

async function saveSubtitleFile(sub, index) {
  const baseName = sanitizeFilename(document.getElementById("filename").value);
  const ext = sub.subFormat === "srt" || /\.srt(\?|$)/i.test(sub.url) ? "srt" : "vtt";
  const filename = `${baseName}.sub${index}.${ext}`;

  if (sub.content) {
    triggerBlobDownload(sub.content, filename);
    showToast(`Saved ${filename}`);
    return;
  }

  try {
    const resp = await fetch(sub.url, { credentials: "include" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const text = await resp.text();
    if (/^\s*<(!doctype|html)/i.test(text)) {
      throw new Error("Blocked response");
    }
    triggerBlobDownload(text, filename);
    showToast(`Saved ${filename}`);
  } catch {
    showToast("Could not fetch subtitle directly");
  }
}

function buildDownloadSubCmd(subUrl, subItem, subFileExpr, idx, s, fallbackItem, hasRefVar) {
  const q = (v) => quoteArg(v, s.shell);
  const subRef = subItem?.referer || fallbackItem?.referer || "";
  const subOrigin = subItem?.origin || fallbackItem?.origin || "";
  const subUa = subItem?.userAgent || fallbackItem?.userAgent || "";
  const refArg =
    hasRefVar && fallbackItem && subRef === fallbackItem.referer
      ? s.shell === "bash"
        ? '"$r"'
        : "$r"
      : q(subRef);

  if (s.impersonate) {
    const ytArgs = ["yt-dlp", "--impersonate", "chrome", "--write-pages", "--no-warnings", "-o", q("sub.%(ext)s")];
    if (subRef) ytArgs.push("--referer", refArg);
    if (subOrigin) ytArgs.push("--add-header", q(`Origin:${subOrigin}`));
    ytArgs.push(q(subUrl));

    const tmpDir = `.ytdlp_sub${idx}`;

    if (s.shell === "bash") {
      return (
        `( d=${q(tmpDir)}; rm -rf "$d" ${subFileExpr} && mkdir -p "$d" && ` +
        `( cd "$d" && ${ytArgs.join(" ")} >/dev/null 2>&1 || true ); ` +
        `f=$(find "$d" -maxdepth 1 -type f | head -n 1); ` +
        `if [ -s "$f" ] && ! head -n 3 "$f" | grep -qiE '^\\s*<(!doctype|html)'; then mv -f "$f" ${subFileExpr}; fi; ` +
        `rm -rf "$d"; [ -s ${subFileExpr} ] )`
      );
    }

    return (
      `& { $d=${q(tmpDir)}; Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue; ` +
      `Remove-Item -LiteralPath ${subFileExpr} -ErrorAction SilentlyContinue; ` +
      `New-Item -ItemType Directory -Force $d | Out-Null; Push-Location $d; ` +
      `${ytArgs.join(" ")} 2>&1 | Out-Null; ` +
      `$f = Get-ChildItem -File | Where-Object { $_.Length -gt 0 } | Sort-Object Length -Descending | Select-Object -First 1; Pop-Location; ` +
      `if ($f -and (((Get-Content -LiteralPath $f.FullName -Encoding utf8 -TotalCount 3) -join '') -notmatch '(?i)^\\s*<(?:!doctype|html)')) ` +
      `{ Move-Item -LiteralPath $f.FullName -Destination ${subFileExpr} -Force }; ` +
      `Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue; $global:LASTEXITCODE = 0; ` +
      `if (-not (Test-Path -LiteralPath ${subFileExpr})) { throw 'Subtitle download failed' } }`
    );
  }

  if (s.shell === "bash") {
    const parts = ["curl", "-fsSL"];
    if (subRef) {
      parts.push(
        "-H",
        hasRefVar && fallbackItem && subRef === fallbackItem.referer ? '"Referer: $r"' : q(`Referer: ${subRef}`)
      );
    }
    if (subOrigin) parts.push("-H", q(`Origin: ${subOrigin}`));
    if (subUa) parts.push("-A", q(subUa));
    parts.push("-o", subFileExpr, q(subUrl));
    return parts.join(" ");
  }

  const headers = [];
  if (subRef) headers.push(`'Referer'=${refArg}`);
  if (subOrigin) headers.push(`'Origin'=${q(subOrigin)}`);
  if (subUa) headers.push(`'User-Agent'=${q(subUa)}`);
  const headerArg = headers.length ? `-Headers @{${headers.join("; ")}} ` : "";
  return `Invoke-WebRequest ${headerArg}-Uri ${q(subUrl)} -OutFile ${subFileExpr}`;
}

function buildStandaloneSubtitleCmd(sub, idx) {
  const s = getSettingsFromUI();
  const q = (v) => quoteArg(v, s.shell);
  const baseName = sanitizeFilename(document.getElementById("filename").value);
  const subExt = sub.subFormat === "srt" || /\.srt(\?|$)/i.test(sub.url) ? "srt" : "vtt";
  const subFileExpr = q(`${baseName}.sub${idx}.${subExt}`);
  const fallbackStream = getPrimaryStream();
  return buildDownloadSubCmd(sub.url, sub, subFileExpr, idx, s, fallbackStream, false);
}

function buildVideoOnlyCmd(item) {
  const s = getSettingsFromUI();
  const q = (v) => quoteArg(v, s.shell);
  const baseName = sanitizeFilename(document.getElementById("filename").value);
  return [
    "yt-dlp",
    ...getBaseRetryArgs(s),
    `-r ${s.videoRate}`,
    "-f",
    q("bv*"),
    "--remux-video mkv",
    "-o",
    q(`${baseName}.video.%(ext)s`),
    ...getHeaderArgs(item, s),
    q(item.url)
  ].join(" ");
}

function buildAllAudioCmd(item) {
  const s = getSettingsFromUI();
  const q = (v) => quoteArg(v, s.shell);
  const baseName = sanitizeFilename(document.getElementById("filename").value);
  return [
    "yt-dlp",
    ...getBaseRetryArgs(s),
    `-r ${s.audioRate}`,
    "--audio-multistreams",
    "-f",
    q("mergeall[vcodec=none]/ba"),
    "--merge-output-format mkv",
    "--remux-video mkv",
    "-o",
    q(`${baseName}.audio.%(ext)s`),
    ...getHeaderArgs(item, s),
    q(item.url)
  ].join(" ");
}

function buildSingleAudioTrackCmd(item, track, idx) {
  const s = getSettingsFromUI();
  const q = (v) => quoteArg(v, s.shell);
  const baseName = sanitizeFilename(document.getElementById("filename").value);
  const slug = sanitizeTrackSlug(track.name || track.lang, `track${idx + 1}`);
  const outTpl = `${baseName}.audio.${slug}.%(ext)s`;

  if (track.uri) {
    return [
      "yt-dlp",
      ...getBaseRetryArgs(s),
      `-r ${s.audioRate}`,
      "--remux-video mkv",
      "-o",
      q(outTpl),
      ...getHeaderArgs(item, s),
      q(track.uri)
    ].join(" ");
  }

  const selectors = [];
  if (track.groupId && track.name) {
    selectors.push(`${track.groupId}-${track.name}`);
  }
  if (track.lang) {
    selectors.push(`ba[language=${track.lang}]`);
  }
  selectors.push("ba");

  return [
    "yt-dlp",
    ...getBaseRetryArgs(s),
    `-r ${s.audioRate}`,
    "-f",
    q(selectors.join("/")),
    "--remux-video mkv",
    "-o",
    q(outTpl),
    ...getHeaderArgs(item, s),
    q(item.url)
  ].join(" ");
}

function buildEmbeddedSubTrackCmd(item, track, idx) {
  const s = getSettingsFromUI();
  const q = (v) => quoteArg(v, s.shell);
  const baseName = sanitizeFilename(document.getElementById("filename").value);
  const slug = sanitizeTrackSlug(track.name || track.lang, `sub${idx + 1}`);
  const subArgs = track.lang ? ["--write-subs", "--sub-langs", q(track.lang)] : ["--write-subs", "--all-subs"];

  return [
    "yt-dlp",
    "--skip-download",
    ...getBaseRetryArgs(s),
    ...subArgs,
    "-o",
    q(`${baseName}.${slug}.%(ext)s`),
    ...getHeaderArgs(item, s),
    q(item.url)
  ].join(" ");
}

function buildMergeLocalCmd(item) {
  const s = getSettingsFromUI();
  const q = (v) => quoteArg(v, s.shell);
  const baseName = sanitizeFilename(document.getElementById("filename").value);
  const useSplit = s.multiAudio && item.audioTracks.length > 0;
  const hasExternalSubs = selectedSubs.size > 0;

  const ffInputs = [];
  const ffMaps = [];
  let inputIdx = 0;

  if (useSplit) {
    ffInputs.push(`-i ${q(`${baseName}.video.mkv`)}`, `-i ${q(`${baseName}.audio.mkv`)}`);
    ffMaps.push("-map 0:v", "-map 1:a", "-map 1:s?");
    inputIdx = 2;
  } else {
    const ext = s.multiAudio ? "mkv" : "mp4";
    ffInputs.push(`-i ${q(`${baseName}.${ext}`)}`);
    ffMaps.push("-map 0");
    inputIdx = 1;
  }

  const subMetaFlags = [];
  let subIdx = 1;
  for (const subUrl of selectedSubs) {
    const subItem = items.find((i) => i.url === subUrl);
    const subExt = subItem?.subFormat === "srt" || /\.srt(\?|$)/i.test(subUrl) ? "srt" : "vtt";
    ffInputs.push(`-i ${q(`${baseName}.sub${subIdx}.${subExt}`)}`);
    ffMaps.push(`-map ${inputIdx}`);

    const outSubIdx = subIdx - 1;
    if (subItem?.lang) {
      subMetaFlags.push(`-metadata:s:s:${outSubIdx}`, q(`language=${subItem.lang}`));
    }
    if (subItem?.label) {
      subMetaFlags.push(`-metadata:s:s:${outSubIdx}`, q(`title=${subItem.label}`));
    }

    inputIdx++;
    subIdx++;
  }

  const finalOut = useSplit ? `${baseName}.mkv` : `${baseName}_merged.mkv`;
  const codecFlags = hasExternalSubs
    ? ["-c:v copy", "-c:a copy", "-c:s srt", "-disposition:s 0", ...subMetaFlags].join(" ")
    : "-c copy";

  return `ffmpeg -y ${ffInputs.join(" ")} ${ffMaps.join(" ")} ${codecFlags} ${q(finalOut)}`;
}

function buildCleanupCmd(fileExprs, shell) {
  if (shell === "bash") {
    return `rm -f ${fileExprs.join(" ")}`;
  }
  return `Remove-Item -LiteralPath ${fileExprs.join(", ")} -ErrorAction SilentlyContinue`;
}

function buildCommand(item, mode) {
  const s = getSettingsFromUI();
  const isBash = s.shell === "bash";
  const q = (v) => quoteArg(v, s.shell);
  const joiner = s.shell === "ps5" ? "; " : " && ";
  const baseName = sanitizeFilename(document.getElementById("filename").value);

  if (mode === "formats") {
    return ["yt-dlp", "-F", ...getHeaderArgs(item, s), q(item.url)].join(" ");
  }

  const useSplitPipeline = s.multiAudio && item.audioTracks.length > 0;
  const hasExternalSubs = selectedSubs.size > 0;
  const useVars = useSplitPipeline || hasExternalSubs;

  const varDecls = [];
  const nameRef = (suffix) => (useVars ? `"\${n}${suffix}"` : q(`${baseName}${suffix}`));
  const urlArg = useVars ? (isBash ? '"$u"' : "$u") : q(item.url);
  const hasRefVar = useVars && Boolean(item.referer);
  const refArg = hasRefVar ? (isBash ? '"$r"' : "$r") : q(item.referer);

  if (useVars) {
    if (isBash) {
      varDecls.push(`n=${q(baseName)}`, `u=${q(item.url)}`);
      if (hasRefVar) varDecls.push(`r=${q(item.referer)}`);
    } else {
      varDecls.push(`$n=${q(baseName)}`, `$u=${q(item.url)}`);
      if (hasRefVar) varDecls.push(`$r=${q(item.referer)}`);
    }
  }

  const commonHeaders = getHeaderArgs(item, s, hasRefVar ? refArg : null);
  const baseRetry = getBaseRetryArgs(s);

  const steps = [];
  if (varDecls.length) {
    steps.push(varDecls.join("; "));
  }

  const tempFiles = [];
  const ffInputs = [];
  const ffMaps = [];
  let inputIdx = 0;

  if (useSplitPipeline) {
    const videoExpr = nameRef(".video.mkv");
    const audioExpr = nameRef(".audio.mkv");
    tempFiles.push(videoExpr, audioExpr);

    const videoCmd = [
      "yt-dlp",
      ...baseRetry,
      `-r ${s.videoRate}`,
      "-f",
      q("bv*"),
      "--remux-video mkv",
      "-o",
      nameRef(".video.%(ext)s"),
      ...commonHeaders,
      urlArg
    ].join(" ");

    const audioCmd = [
      "yt-dlp",
      ...baseRetry,
      `-r ${s.audioRate}`,
      "--audio-multistreams",
      "-f",
      q("mergeall[vcodec=none]"),
      "--merge-output-format mkv",
      "--remux-video mkv",
      ...(s.embedSubs ? ["--write-subs", "--all-subs", "--embed-subs"] : []),
      "-o",
      nameRef(".audio.%(ext)s"),
      ...commonHeaders,
      urlArg
    ].join(" ");

    const pauseCmd = isBash ? "sleep 5" : "Start-Sleep -Seconds 5";
    steps.push(videoCmd, pauseCmd, audioCmd);
    ffInputs.push(`-i ${videoExpr}`, `-i ${audioExpr}`);
    ffMaps.push("-map 0:v", "-map 1:a", "-map 1:s?");
    inputIdx = 2;
  } else {
    const ext = s.multiAudio ? "mkv" : "mp4";
    const singleExpr = nameRef(`.${ext}`);
    const formatArgs = s.multiAudio
      ? ["--audio-multistreams", "-f", q("bv*+mergeall[vcodec=none]/bv*+ba/b"), "--merge-output-format mkv"]
      : ["-f", q("bv*+ba/b"), "--merge-output-format mp4"];

    const singleCmd = [
      "yt-dlp",
      ...baseRetry,
      `-r ${s.videoRate}`,
      ...formatArgs,
      ...(s.embedSubs ? ["--write-subs", "--all-subs", "--embed-subs"] : []),
      "-o",
      nameRef(".%(ext)s"),
      ...commonHeaders,
      urlArg
    ].join(" ");

    steps.push(singleCmd);
    if (!hasExternalSubs) return singleCmd;

    ffInputs.push(`-i ${singleExpr}`);
    ffMaps.push("-map 0");
    inputIdx = 1;
  }

  const subMetaFlags = [];
  let subIdx = 1;
  for (const subUrl of selectedSubs) {
    const subItem = items.find((i) => i.url === subUrl);
    const subExt = subItem?.subFormat === "srt" || /\.srt(\?|$)/i.test(subUrl) ? "srt" : "vtt";
    const subExpr = nameRef(`.sub${subIdx}.${subExt}`);
    tempFiles.push(subExpr);

    steps.push(buildDownloadSubCmd(subUrl, subItem, subExpr, subIdx, s, item, hasRefVar));
    ffInputs.push(`-i ${subExpr}`);
    ffMaps.push(`-map ${inputIdx}`);

    const outSubIdx = subIdx - 1;
    if (subItem?.lang) {
      subMetaFlags.push(`-metadata:s:s:${outSubIdx}`, q(`language=${subItem.lang}`));
    }
    if (subItem?.label) {
      subMetaFlags.push(`-metadata:s:s:${outSubIdx}`, q(`title=${subItem.label}`));
    }

    inputIdx++;
    subIdx++;
  }

  const finalExpr = useSplitPipeline ? nameRef(".mkv") : nameRef("_merged.mkv");
  const codecFlags = hasExternalSubs
    ? ["-c:v copy", "-c:a copy", "-c:s srt", "-disposition:s 0", ...subMetaFlags].join(" ")
    : "-c copy";
  steps.push(`ffmpeg -y ${ffInputs.join(" ")} ${ffMaps.join(" ")} ${codecFlags} ${finalExpr}`);

  if (tempFiles.length) {
    if (s.shell === "ps5") {
      steps.push(`if ($LASTEXITCODE -eq 0) { ${buildCleanupCmd(tempFiles, s.shell)} }`);
    } else {
      steps.push(buildCleanupCmd(tempFiles, s.shell));
    }
  }

  if (varDecls.length) {
    return `${steps[0]}; ${steps.slice(1).join(joiner)}`;
  }
  return steps.join(joiner);
}

function createMetaRow(label, value) {
  const div = document.createElement("div");
  div.className = "meta";
  const strong = document.createElement("strong");
  strong.textContent = `${label}: `;
  div.append(strong, document.createTextNode(value));
  return div;
}

function createButton(text, className, title, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  if (className) btn.className = className;
  if (title) btn.title = title;
  btn.textContent = text;
  btn.addEventListener("click", onClick);
  return btn;
}

function renderTracksSection(item) {
  if (!item.audioTracks.length && !item.subTracks.length) return null;

  const box = document.createElement("div");
  box.className = "track-box";

  const heading = document.createElement("div");
  heading.className = "track-heading";
  heading.textContent = "Individual Tracks";
  box.appendChild(heading);

  item.audioTracks.forEach((track, idx) => {
    const row = document.createElement("div");
    row.className = "track-row";

    const info = document.createElement("div");
    info.className = "track-info";

    const badge = document.createElement("span");
    badge.className = "badge audio";
    badge.textContent = "AUDIO";
    info.appendChild(badge);

    if (track.isDefault) {
      const defBadge = document.createElement("span");
      defBadge.className = "badge def";
      defBadge.textContent = "DEF";
      info.appendChild(defBadge);
    }

    const labelText = `${track.name}${track.lang ? ` [${track.lang}]` : ""}`;
    info.appendChild(document.createTextNode(labelText));
    info.title = track.uri || labelText;

    const actions = document.createElement("div");
    actions.className = "track-actions";
    actions.appendChild(
      createButton("Copy Cmd", "mini", `Copy yt-dlp command for ${track.name}`, async () => {
        await navigator.clipboard.writeText(buildSingleAudioTrackCmd(item, track, idx));
        showToast(`Copied audio command (${track.name})`);
      })
    );

    if (track.uri) {
      actions.appendChild(
        createButton("URL", "mini", "Copy audio playlist URL", async () => {
          await navigator.clipboard.writeText(track.uri);
          showToast("Audio track URL copied");
        })
      );
    }

    row.append(info, actions);
    box.appendChild(row);
  });

  item.subTracks.forEach((track, idx) => {
    const row = document.createElement("div");
    row.className = "track-row";

    const info = document.createElement("div");
    info.className = "track-info";

    const badge = document.createElement("span");
    badge.className = "badge sub";
    badge.textContent = "SUB";
    info.appendChild(badge);

    const labelText = `${track.name}${track.lang ? ` [${track.lang}]` : ""}`;
    info.appendChild(document.createTextNode(labelText));
    info.title = track.uri || labelText;

    const actions = document.createElement("div");
    actions.className = "track-actions";
    actions.appendChild(
      createButton("Copy Cmd", "mini", `Copy yt-dlp command for ${track.name}`, async () => {
        await navigator.clipboard.writeText(buildEmbeddedSubTrackCmd(item, track, idx));
        showToast(`Copied subtitle command (${track.name})`);
      })
    );

    if (track.uri) {
      actions.appendChild(
        createButton("URL", "mini", "Copy subtitle playlist URL", async () => {
          await navigator.clipboard.writeText(track.uri);
          showToast("Subtitle URL copied");
        })
      );
    }

    row.append(info, actions);
    box.appendChild(row);
  });

  return box;
}

function render() {
  const root = document.getElementById("content");
  root.textContent = "";

  const streams = items
    .filter((i) => i.kind !== "subtitle")
    .sort((a, b) => {
      const rank = { master: 0, unknown_m3u8: 1, media: 2 };
      return (rank[a.kind] ?? 3) - (rank[b.kind] ?? 3) || b.ts - a.ts;
    });

  const subs = items.filter((i) => i.kind === "subtitle");

  if (!streams.length && !subs.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "No HLS streams captured yet. Reload the page and start video playback.";
    root.appendChild(empty);
    return;
  }

  if (streams.length) {
    const title = document.createElement("div");
    title.className = "section-title";
    title.textContent = `Captured Streams (${streams.length})`;
    root.appendChild(title);

    for (const item of streams) {
      const card = document.createElement("div");
      card.className = `card${item.kind === "master" ? " master" : ""}`;

      const badgeRow = document.createElement("div");
      const badge = document.createElement("span");
      const badgeCls = item.kind === "master" ? "master" : item.kind === "media" ? "media" : "unknown";
      badge.className = `badge ${badgeCls}`;
      badge.textContent =
        item.kind === "master"
          ? "MASTER M3U8"
          : item.kind === "media"
          ? "MEDIA PLAYLIST (Audio may be separate)"
          : "M3U8";
      badgeRow.appendChild(badge);
      card.appendChild(badgeRow);

      if (item.kind === "master" && !item.audioTracks.length) {
        const info = document.createElement("div");
        info.className = "tracks-summary";
        info.textContent = `Variants: ${item.variants} (audio may be muxed)`;
        card.appendChild(info);
      }

      const shortUrl = item.url.length > 110 ? `${item.url.slice(0, 110)}...` : item.url;
      card.appendChild(createMetaRow("URL", shortUrl));
      card.appendChild(createMetaRow("Referer", item.referer || "-"));

      const actions = document.createElement("div");
      actions.className = "actions";

      actions.appendChild(
        createButton("Copy Full Command", "primary", "Copy complete video, audio, subtitle, and merge command", async () => {
          await navigator.clipboard.writeText(buildCommand(item, "download"));
          showToast("Full download command copied");
        })
      );

      actions.appendChild(
        createButton("Video Only", "secondary", "Download only the video track (.video.mkv)", async () => {
          await navigator.clipboard.writeText(buildVideoOnlyCmd(item));
          showToast("Video-only command copied");
        })
      );

      if (item.kind === "master" || item.audioTracks.length > 0) {
        actions.appendChild(
          createButton("All Audio", "secondary", "Download only audio tracks (.audio.mkv)", async () => {
            await navigator.clipboard.writeText(buildAllAudioCmd(item));
            showToast("All-audio command copied");
          })
        );
      }

      actions.appendChild(
        createButton("Merge Local", "", "Copy ffmpeg command to merge already-downloaded local files", async () => {
          await navigator.clipboard.writeText(buildMergeLocalCmd(item));
          showToast("Local ffmpeg merge command copied");
        })
      );

      actions.appendChild(
        createButton("Formats (-F)", "", "List available stream formats", async () => {
          await navigator.clipboard.writeText(buildCommand(item, "formats"));
          showToast("Format listing command copied");
        })
      );

      actions.appendChild(
        createButton("URL", "", "Copy playlist URL", async () => {
          await navigator.clipboard.writeText(item.url);
          showToast("Playlist URL copied");
        })
      );

      card.appendChild(actions);

      const tracksSection = renderTracksSection(item);
      if (tracksSection) {
        card.appendChild(tracksSection);
      }

      root.appendChild(card);
    }
  }

  if (subs.length) {
    const title = document.createElement("div");
    title.className = "section-title";
    title.textContent = `External Subtitles (${subs.length}) — Check for bulk or download individually`;
    root.appendChild(title);

    subs.forEach((sub, idx) => {
      const row = document.createElement("div");
      row.className = "sub-item";

      const label = document.createElement("label");
      label.className = "sub-label";

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = selectedSubs.has(sub.url);
      cb.addEventListener("change", () => {
        if (cb.checked) selectedSubs.add(sub.url);
        else selectedSubs.delete(sub.url);
      });

      const textWrap = document.createElement("span");
      const fmtBadge = document.createElement("span");
      fmtBadge.className = "badge sub";
      fmtBadge.textContent = (sub.subFormat || "vtt").toUpperCase();

      const prefix = sub.label || sub.lang ? `[${[sub.label, sub.lang].filter(Boolean).join(" / ")}] ` : "";
      const displayUrl = sub.url.length > 84 ? `${sub.url.slice(0, 84)}...` : sub.url;
      textWrap.append(fmtBadge, document.createTextNode(`${prefix}${displayUrl}`));

      label.append(cb, textWrap);

      const subActions = document.createElement("div");
      subActions.className = "sub-actions";

      subActions.appendChild(
        createButton("Save", "mini", "Save subtitle directly from browser", () => saveSubtitleFile(sub, idx + 1))
      );

      subActions.appendChild(
        createButton("Copy Cmd", "mini", "Copy standalone download command for this subtitle", async () => {
          await navigator.clipboard.writeText(buildStandaloneSubtitleCmd(sub, idx + 1));
          showToast(`Subtitle #${idx + 1} command copied`);
        })
      );

      subActions.appendChild(
        createButton("URL", "mini", "Copy subtitle URL", async () => {
          await navigator.clipboard.writeText(sub.url);
          showToast("Subtitle URL copied");
        })
      );

      row.append(label, subActions);
      root.appendChild(row);
    });
  }
}

async function init() {
  await loadSettings();

  for (const id of ["shell", "videoRate", "audioRate", "sleep", "multiAudio", "embedSubs", "impersonate"]) {
    document.getElementById(id).addEventListener("change", saveSettings);
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab;
  document.getElementById("filename").value = sanitizeFilename(tab?.title || "video");

  if (!tab?.id) return;
  const res = await chrome.runtime.sendMessage({ type: "GET_ITEMS", tabId: tab.id });
  items = res?.items || [];
  render();
}

document.getElementById("clearBtn").addEventListener("click", async () => {
  if (!activeTab?.id) return;
  await chrome.runtime.sendMessage({ type: "CLEAR_ITEMS", tabId: activeTab.id });
  items = [];
  selectedSubs.clear();
  render();
});

init();
