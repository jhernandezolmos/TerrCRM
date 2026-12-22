/** A separate top-level document. No CRM data, account credentials or call
 * identifiers are passed to it. Only the requesting window receives text. */
import "../../styles.css";
import "./capture.css";

interface Recognition {
  processLocally?: boolean;
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: (event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
  onstart: () => void;
  start(track?: MediaStreamTrack): void;
  stop(): void;
  abort(): void;
}
type Pack = { langs: string[]; processLocally: true };
interface Speech {
  new(): Recognition;
  available?(pack: Pack): Promise<string>;
  install?(pack: Pack): Promise<boolean>;
}
const browser = window as Window & { SpeechRecognition?: Speech; webkitSpeechRecognition?: Speech };
const Speech = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
const start = document.querySelector<HTMLButtonElement>("#start")!;
const stop = document.querySelector<HTMLButtonElement>("#stop")!;
const install = document.querySelector<HTMLButtonElement>("#install")!;
const language = document.querySelector<HTMLSelectElement>("#language")!;
const permission = document.querySelector<HTMLInputElement>("#permission")!;
const status = document.querySelector<HTMLElement>("#status")!;
const latest = document.querySelector<HTMLElement>("#latest")!;
const fallback = "Local speech recognition is unavailable. Paste a transcript or import a TXT, VTT or SRT file in Terr.";
const tab = location.search === "?source=tab";
const tabHelp = "Choose a browser tab and enable tab audio. Screen and window sources are unsupported.";
if (tab) {
  document.querySelector("h1")!.textContent = "Caption a call tab";
  document.querySelector("#source")!.textContent =
    "Select the meeting tab and share tab audio. Only sound played by that tab is transcribed. Your microphone stays off. Terr discards the video track immediately and saves no audio.";
  start.textContent = "Choose call tab";
}
let audio: MediaStreamTrack | undefined;
function releaseAudio() {
  audio?.stop();
  audio = undefined;
}

// getDisplayMedia requires video even for audio-only applications. Check the
// chosen surface, close the video track immediately, and never render it.
async function tabAudio(): Promise<MediaStreamTrack | undefined> {
  const request = {
    video: { displaySurface: "browser" }, audio: true,
    monitorTypeSurfaces: "exclude", systemAudio: "exclude", surfaceSwitching: "exclude", selfBrowserSurface: "exclude",
  };
  const stream = await navigator.mediaDevices.getDisplayMedia(request);
  let track: MediaStreamTrack | undefined;
  try {
    if (stream.getVideoTracks()[0]?.getSettings().displaySurface !== "browser") return;
    track = stream.getAudioTracks().find(t => t.readyState === "live");
    return track;
  } finally {
    for (const other of stream.getTracks()) if (other !== track) other.stop();
  }
}
let port: MessagePort | undefined;
let recognition: Recognition | undefined;
let ready = false;
let check = 0;
const pack = (): Pack => ({ langs: [language.value], processLocally: true });
function buttons() {
  start.disabled = !ready || !permission.checked;
  start.hidden = !!recognition || !install.hidden;
  stop.hidden = !recognition;
  permission.disabled = !!recognition || !ready;
}
function setStatus(message: string) {
  status.textContent = message;
  port?.postMessage({ type: "status", message, listening: !!recognition });
}

async function checkLanguage() {
  const request = ++check;
  ready = false;
  install.hidden = true;
  buttons();
  if (!Speech || !window.isSecureContext) return setStatus(fallback);
  if (tab && !navigator.mediaDevices?.getDisplayMedia) return setStatus("Tab audio is unavailable in this browser. Import a transcript instead.");
  try {
    // Checking for the property *before* writing it avoids silently creating
    // an expando on older browsers that only offer remote recognition.
    const probe = new Speech();
    if (!("processLocally" in probe)) return setStatus(fallback);
    language.disabled = false;
    setStatus("Checking on-device support…");
    const availability = Speech.available ? await Speech.available(pack()) : "available";
    if (request !== check) return;
    if (availability === "available") {
      ready = true;
      setStatus("Ready. Start when everyone has agreed.");
    } else if (availability === "downloadable" && Speech.install) {
      install.hidden = false;
      setStatus("Your browser needs a language pack for this device. Download it or select another language.");
    } else if (availability === "downloading") {
      setStatus("Language pack downloading. Reopen captions once it finishes.");
    } else setStatus(fallback);
  } catch {
    if (request === check) setStatus(fallback);
  }
  buttons();
}

install.onclick = async () => {
  if (!Speech?.install || !port || recognition) return;
  install.disabled = language.disabled = true;
  setStatus("Downloading the language pack in your browser…");
  try {
    if (await Speech.install(pack())) await checkLanguage();
    else setStatus("Language pack unavailable. Try another language or import your transcript.");
  } catch { setStatus("Download failed. Choose another language or try again."); }
  install.disabled = language.disabled = false;
};
language.onchange = () => { void checkLanguage(); };
permission.onchange = buttons;
let firstStart: number | undefined;
start.onclick = async () => {
  if (!port || !ready || !permission.checked || recognition || !Speech) return;
  try {
    const engine = new Speech();
    if (!("processLocally" in engine)) return setStatus(fallback);
    engine.processLocally = true;
    if (engine.processLocally !== true) return setStatus(fallback);
    engine.lang = language.value;
    engine.continuous = true;
    engine.interimResults = true;
    let failure = "";
    engine.onstart = () => {
      if (recognition !== engine) return;
      firstStart ??= performance.now();
      setStatus(tab ? "Listening to tab audio on this device…" : "Listening on this device…");
    };
    engine.onresult = e => {
      if (recognition !== engine) return;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const entry = e.results[i]!;
        const text = entry[0].transcript.trim();
        latest.textContent = text;
        if (entry.isFinal && text) {
          port?.postMessage({ type: "caption", seconds: firstStart === undefined ? 0 : Math.floor((performance.now() - firstStart) / 1000), text });
        }
      }
    };
    engine.onerror = event => {
      if (recognition !== engine) return;
      releaseAudio();
      failure = event.error === "not-allowed" ? (tab ? "Tab recognition is unavailable. Try importing a transcript." : "Microphone permission denied. Check your browser settings.")
        : event.error === "no-speech" ? "No speech detected. Check your audio source and try again." : fallback;
      setStatus(failure);
    };
    engine.onend = () => {
      if (recognition !== engine) return;
      recognition = undefined;
      releaseAudio();
      language.disabled = false;
      stop.disabled = false;
      setStatus(failure || "Captions stopped. Review the draft in Terr.");
      buttons();
    };
    recognition = engine;
    language.disabled = true;
    buttons();
    if (tab) {
      setStatus(tabHelp);
      stop.disabled = true;
      const track = await tabAudio();
      if (recognition !== engine || !port) { track?.stop(); return; }
      if (!track || track.readyState !== "live") throw new Error();
      audio = track;
      track.addEventListener("ended", () => { if (recognition === engine) stop.click(); }, { once: true });
      stop.disabled = false;
      engine.start(track);
    } else {
      setStatus("Waiting for your microphone…");
      engine.start();
    }
  } catch {
    recognition = undefined;
    releaseAudio();
    stop.disabled = false;
    language.disabled = false;
    setStatus(tab ? tabHelp : fallback);
    buttons();
  }
};
stop.onclick = () => {
  if (!recognition) return;
  stop.disabled = true;
  setStatus("Finishing captions…");
  try { recognition.stop(); } catch { shutdown(); } finally { releaseAudio(); }
};

function shutdown() {
  const engine = recognition;
  recognition = undefined;
  releaseAudio();
  engine?.abort();
  port?.postMessage({ type: "closed" });
  port?.close();
  port = undefined;
  window.close();
}
document.querySelector<HTMLButtonElement>("#close")!.onclick = shutdown;
window.addEventListener("pagehide", () => { releaseAudio(); recognition?.abort(); port?.close(); });
function connect(event: MessageEvent) {
  if (!window.opener || event.source !== window.opener || event.origin !== location.origin ||
      event.data !== "terr-captions-connect" || !event.ports[0]) return;
  window.removeEventListener("message", connect);
  port = event.ports[0];
  port.onmessage = e => { if (e.data === "close") shutdown(); };
  void checkLanguage();
  window.setInterval(() => { if (!window.opener || window.opener.closed) shutdown(); }, 1000);
}
if (window.opener) {
  window.addEventListener("message", connect);
  window.opener.postMessage("terr-captions-ready", location.origin);
}
