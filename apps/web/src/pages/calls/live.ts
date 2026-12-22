/** Bind only to the same-origin window opened by this click. Speech travels
 * over a private port, never in URLs, local storage or broadcast messages. */
export function openCaptions(source: "mic" | "tab", callbacks: {
  caption: (seconds: number, text: string) => void;
  update: (message: string, listening: boolean) => void;
  closed: () => void;
}) {
  const popup = window.open(source === "tab" ? "/captions.html?source=tab" : "/captions.html", "_blank", "popup,width=470,height=680");
  if (!popup) return null;
  let closed = false;
  let port: MessagePort | undefined;
  const poll = window.setInterval(() => { if (popup.closed) close(); }, 500);
  const timeout = window.setTimeout(() => {
    close();
    callbacks.update("Couldn’t open live captions. You can paste a transcript instead.", false);
  }, 15000);
  function close() {
    if (closed) return;
    closed = true;
    window.clearInterval(poll);
    window.clearTimeout(timeout);
    window.removeEventListener("message", connect);
    window.removeEventListener("pagehide", close);
    port?.postMessage("close");
    port?.close();
    if (popup && !popup.closed) popup.close();
    callbacks.closed();
  }
  function connect(event: MessageEvent) {
    if (!popup || event.origin !== location.origin || event.source !== popup || event.data !== "terr-captions-ready") return;
    window.clearTimeout(timeout);
    window.removeEventListener("message", connect);
    const channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = ({ data }) => {
      if (closed) return;
      if (data?.type === "closed") close();
      if (data?.type === "status" && typeof data.message === "string") callbacks.update(data.message, data.listening === true);
      if (data?.type === "caption" && typeof data.text === "string" && Number.isSafeInteger(data.seconds) && data.seconds >= 0) {
        callbacks.caption(data.seconds, data.text);
      }
    };
    popup.postMessage("terr-captions-connect", location.origin, [channel.port2]);
  }
  window.addEventListener("message", connect);
  window.addEventListener("pagehide", close);
  return { close, focus: () => popup.focus() };
}
