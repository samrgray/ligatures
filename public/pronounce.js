// Name pronunciation: record a few seconds of someone saying their name, and play it back.
// Recordings are saved as 16 kHz mono WAV, trimmed of silence at either end, so they play
// in every browser and on the iPhone (which records AAC, which browsers play too).

export const MAX_SECONDS = 10;
const RATE = 16000;

let player = null; // the one <audio> playing now
let playingBtns = [];

/** Play a recording; pressing again stops it. Buttons get .playing while it plays. */
export function playSay(url, btns = []) {
  if (player) {
    const same = player.dataset.url === url;
    stopPlaying();
    if (same) return;
  }
  const a = new Audio(url);
  a.dataset.url = url;
  player = a;
  playingBtns = btns;
  for (const b of btns) b.classList.add('playing');
  const done = () => {
    if (player === a) stopPlaying();
  };
  a.addEventListener('ended', done);
  a.addEventListener('error', done);
  a.play().catch(done);
}

export function stopPlaying() {
  if (player) {
    player.pause();
    player = null;
  }
  for (const b of playingBtns) b.classList.remove('playing');
  playingBtns = [];
}

/**
 * Start recording from the microphone. Returns { stop, cancel }: stop() resolves to
 * { audio (base64 WAV), type, seconds }. Stops by itself after MAX_SECONDS (onAutoStop).
 */
export async function startRecording({ onTick = () => {}, onAutoStop = () => {}, max = MAX_SECONDS } = {}) {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    throw new Error('This browser can’t record audio.');
  }
  stopPlaying();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
  } catch (e) {
    throw new Error(e?.name === 'NotAllowedError' ? 'Ligatures isn’t allowed to use the microphone. Allow it in the browser’s site settings.' : 'Couldn’t use the microphone.');
  }
  const rec = new MediaRecorder(stream);
  const chunks = [];
  rec.addEventListener('dataavailable', (e) => e.data.size && chunks.push(e.data));
  const stopped = new Promise((resolve) => rec.addEventListener('stop', resolve, { once: true }));
  const started = performance.now();
  rec.start();
  const tick = setInterval(() => {
    const s = (performance.now() - started) / 1000;
    onTick(s);
    if (s >= max) onAutoStop();
  }, 100);
  const end = async () => {
    clearInterval(tick);
    if (rec.state !== 'inactive') rec.stop();
    await stopped;
    for (const t of stream.getTracks()) t.stop();
  };
  return {
    async stop() {
      await end();
      return encode(new Blob(chunks, { type: rec.mimeType }));
    },
    cancel: end,
  };
}

/** Whatever the browser recorded → trimmed 16 kHz mono WAV, as base64. */
async function encode(blob) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  let decoded;
  try {
    decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
  } catch {
    throw new Error('Couldn’t read that recording. Try again.');
  } finally {
    ctx.close();
  }
  const frames = Math.max(1, Math.ceil(decoded.duration * RATE));
  const off = new OfflineAudioContext(1, frames, RATE);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  let pcm = (await off.startRendering()).getChannelData(0);

  // Trim the silence before and after, keeping a little air around the words.
  let peak = 0;
  for (const v of pcm) peak = Math.max(peak, Math.abs(v));
  if (peak < 0.01) throw new Error('Didn’t hear anything. Check the microphone and try again.');
  const loud = peak * 0.08;
  let a = pcm.findIndex((v) => Math.abs(v) > loud);
  let b = pcm.length - 1;
  while (b > a && Math.abs(pcm[b]) <= loud) b--;
  const pad = Math.round(RATE * 0.15);
  pcm = pcm.subarray(Math.max(0, a - pad), Math.min(pcm.length, b + pad));
  // Bring it up to a comfortable level.
  const gain = Math.min(4, 0.9 / peak);

  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const dv = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  dv.setUint32(4, 36 + pcm.length * 2, true);
  str(8, 'WAVEfmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // mono
  dv.setUint32(24, RATE, true);
  dv.setUint32(28, RATE * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  str(36, 'data');
  dv.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) dv.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i] * gain)) * 0x7fff, true);

  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { audio: btoa(bin), type: 'audio/wav', seconds: Math.round((pcm.length / RATE) * 10) / 10 };
}
