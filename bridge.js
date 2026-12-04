window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  const msg = event.data;
  if (!msg || msg.source !== "YTDLP_HLS_SNIFFER" || !msg.payload) return;
  if (!chrome.runtime?.id) return;

  chrome.runtime
    .sendMessage({ type: "CAPTURE", payload: msg.payload })
    .catch(() => {});
});
