const headerCache = new Map();
const tabMemory = new Map();
const SKIP_HEADER_CACHE = /\.(jpg|jpeg|png|webp|gif|svg|ico|woff2?|ttf|css|js|ts|m4s)(\?|$)/i;

function getHeader(headers, name) {
  const lower = name.toLowerCase();
  return headers?.find((h) => h.name.toLowerCase() === lower)?.value || "";
}

chrome.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    if (details.tabId < 0 || SKIP_HEADER_CACHE.test(details.url)) return;
    headerCache.set(details.url, {
      referer: getHeader(details.requestHeaders, "referer"),
      origin: getHeader(details.requestHeaders, "origin"),
      userAgent: getHeader(details.requestHeaders, "user-agent"),
      ts: Date.now()
    });

    if (headerCache.size > 400) {
      const oldestKey = headerCache.keys().next().value;
      headerCache.delete(oldestKey);
    }
  },
  { urls: ["<all_urls>"] },
  ["requestHeaders", "extraHeaders"]
);

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0) return;
    const ct = getHeader(details.responseHeaders, "content-type");
    const isM3u8 = /mpegurl/i.test(ct) || /\.m3u8(\?|$)/i.test(details.url);
    const isSub = /text\/vtt|x-subrip/i.test(ct) || /\.(vtt|srt)(\?|$)/i.test(details.url);

    if (!isM3u8 && !isSub) return;

    upsertItem(details.tabId, {
      url: details.url,
      kind: isSub ? "subtitle" : "unknown_m3u8",
      subFormat: /\.srt(\?|$)/i.test(details.url) || /x-subrip/i.test(ct) ? "srt" : "vtt",
      label: "",
      lang: "",
      content: "",
      audioTracks: [],
      subTracks: [],
      variants: 0,
      frameUrl: details.initiator || "",
      origin: details.initiator || "",
      userAgent: ""
    });
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders", "extraHeaders"]
);

async function ensureTabMap(tabId) {
  if (tabMemory.has(tabId)) return tabMemory.get(tabId);
  const key = `tab_${tabId}`;
  const stored = await chrome.storage.session.get(key);
  const map = new Map();
  if (Array.isArray(stored[key])) {
    for (const item of stored[key]) map.set(item.url, item);
  }
  tabMemory.set(tabId, map);
  return map;
}

async function persistTab(tabId, map) {
  const list = Array.from(map.values());
  try {
    await chrome.storage.session.set({ [`tab_${tabId}`]: list });
  } catch {
    const slim = list.map((item) => ({ ...item, content: "" }));
    await chrome.storage.session.set({ [`tab_${tabId}`]: slim }).catch(() => {});
  }

  const hasMaster = list.some((i) => i.kind === "master");
  const count = list.filter((i) => i.kind !== "subtitle").length;

  chrome.action.setBadgeText({
    tabId,
    text: hasMaster ? "M" : count > 0 ? String(count) : ""
  });
  chrome.action.setBadgeBackgroundColor({
    tabId,
    color: hasMaster ? "#22c55e" : "#3b82f6"
  });
}

async function upsertItem(tabId, raw) {
  const map = await ensureTabMap(tabId);
  const cachedHeaders = headerCache.get(raw.url) || {};
  const existing = map.get(raw.url);

  if (existing && existing.kind !== "unknown_m3u8" && raw.kind === "unknown_m3u8") {
    return;
  }

  let fallbackOrigin = raw.origin || "";
  if (!fallbackOrigin && cachedHeaders.referer) {
    try {
      fallbackOrigin = new URL(cachedHeaders.referer).origin;
    } catch {}
  }

  const merged = {
    url: raw.url,
    kind: raw.kind,
    subFormat: raw.subFormat || existing?.subFormat || "vtt",
    label: raw.label || existing?.label || "",
    lang: raw.lang || existing?.lang || "",
    content: raw.content || existing?.content || "",
    audioTracks: raw.audioTracks?.length ? raw.audioTracks : existing?.audioTracks || [],
    subTracks: raw.subTracks?.length ? raw.subTracks : existing?.subTracks || [],
    variants: raw.variants || existing?.variants || 0,
    referer: cachedHeaders.referer || raw.frameUrl || existing?.referer || "",
    origin: cachedHeaders.origin || fallbackOrigin || existing?.origin || "",
    userAgent: cachedHeaders.userAgent || raw.userAgent || existing?.userAgent || "",
    ts: Date.now()
  };

  map.set(raw.url, merged);
  await persistTab(tabId, map);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "CAPTURE" && sender.tab?.id >= 0) {
    upsertItem(sender.tab.id, msg.payload);
    return;
  }

  if (msg.type === "GET_ITEMS") {
    ensureTabMap(msg.tabId).then((map) => {
      sendResponse({ items: Array.from(map.values()) });
    });
    return true;
  }

  if (msg.type === "CLEAR_ITEMS") {
    tabMemory.delete(msg.tabId);
    chrome.storage.session.remove(`tab_${msg.tabId}`).then(() => {
      chrome.action.setBadgeText({ tabId: msg.tabId, text: "" });
      sendResponse({ ok: true });
    });
    return true;
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabMemory.delete(tabId);
  chrome.storage.session.remove(`tab_${tabId}`);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading" && changeInfo.url) {
    tabMemory.delete(tabId);
    chrome.storage.session.remove(`tab_${tabId}`);
    chrome.action.setBadgeText({ tabId, text: "" });
  }
});
