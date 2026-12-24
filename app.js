const $ = id => document.getElementById(id);
const audio = $('audio');
const APIS = ['https://pipedapi.kavin.rocks', 'https://api.piped.private.coffee', 'https://pipedapi-libre.kavin.rocks'];
let tab = 'S', results = [], saved = [], queue = [], pos = 0, token = 0;
let urls = [], nowUrls = [], resolved = {};
const say = text => $('msg').textContent = text;
const time = s => s > 0 ? Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') : '';

/* IndexedDB */
const dbReady = new Promise((ok, no) => {
  const r = indexedDB.open('player', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('tracks', {keyPath: 'id'});
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
async function db(mode, fn) {
  const tx = (await dbReady).transaction('tracks', mode);
  const req = fn(tx.objectStore('tracks'));
  return new Promise((ok, no) => {
    tx.oncomplete = () => ok(req.result);
    tx.onerror = tx.onabort = () => no(tx.error);
  });
}
const load = async () => saved = (await db('readonly', s => s.getAll())).sort((a, b) => b.added - a.added);

/* Piped: свой сервер первым, затем запасные */
async function api(path) {
  const own = localStorage.getItem('api');
  for (const base of new Set([own, ...APIS].filter(Boolean))) {
    try {
      const r = await fetch(base + path, {signal: AbortSignal.timeout(8000)});
      if (!r.ok) continue;
      const data = await r.json();
      if (!data.error) return data;
    } catch {}
  }
  throw new Error('Серверы Piped не отвечают. Укажите другой в «Сервер Piped».');
}
async function stream(id) {
  if (resolved[id] && Date.now() - resolved[id].at < 36e5) return resolved[id].s;
  const data = await api('/streams/' + encodeURIComponent(id));
  const list = (data.audioStreams || []).sort((a, b) =>
    b.mimeType.includes('mp4') - a.mimeType.includes('mp4') || b.bitrate - a.bitrate);
  if (!list.length) throw new Error('Сервер не отдал аудио для этого трека.');
  resolved[id] = {s: list[0], at: Date.now()};
  return list[0];
}

$('form').onsubmit = async e => {
  e.preventDefault();
  say('Ищу…');
  try {
    const q = encodeURIComponent($('q').value);
    const data = await api(`/search?q=${q}&filter=music_songs`);
    results = data.items.filter(i => i.url?.startsWith('/watch')).map(i => ({
      id: i.url.split('v=')[1], title: i.title, artist: i.uploaderName,
      duration: i.duration, thumb: i.thumbnail
    }));
    say(results.length ? '' : 'Ничего не найдено.');
    render();
  } catch (err) { say(err.message); }
};

function render() {
  urls.forEach(URL.revokeObjectURL); urls = [];
  const items = tab === 'S' ? results : saved;
  $('list').replaceChildren(...items.map((track, i) => {
    const row = document.createElement('div'); row.className = 'row';
    const img = new Image(); img.alt = '';
    if (track.cover) urls.push(img.src = URL.createObjectURL(track.cover));
    else if (track.thumb) img.src = track.thumb;
    const info = document.createElement('div'); info.className = 'info';
    const b = document.createElement('b'), span = document.createElement('span');
    b.textContent = track.title;
    span.textContent = [track.artist, time(track.duration)].filter(Boolean).join(', ');
    info.append(b, span);
    info.onclick = () => { queue = [...items]; play(i); };
    const btn = document.createElement('button');
    const has = saved.some(s => s.id === track.id);
    btn.textContent = tab === 'O' ? 'Удалить' : has ? 'Скачано' : 'Скачать';
    btn.disabled = tab === 'S' && has;
    btn.onclick = () => tab === 'O' ? remove(track.id) : download(track, btn);
    row.append(img, info, btn);
    return row;
  }));
  if (tab === 'O' && !saved.length) say('Пока пусто. Скачайте треки во вкладке «Поиск».');
}

async function download(track, btn) {
  btn.disabled = true; btn.textContent = '0%';
  try {
    const s = await stream(track.id);
    const r = await fetch(s.url);
    if (!r.ok) throw new Error('Ошибка загрузки ' + r.status);
    const total = +r.headers.get('content-length') || s.contentLength;
    const reader = r.body.getReader(), chunks = [];
    let got = 0;
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      chunks.push(value); got += value.length;
      btn.textContent = total > 0 ? Math.min(99, Math.round(got / total * 100)) + '%' : (got / 1e6).toFixed(1) + ' МБ';
    }
    if (total > 0 && got < total) throw new Error('Файл скачался не полностью.');
    const cover = await fetch(track.thumb).then(x => x.ok ? x.blob() : null).catch(() => null);
    const audioBlob = new Blob(chunks, {type: s.mimeType});
    await db('readwrite', st => st.put({...track, audio: audioBlob, cover, added: Date.now()}));
    navigator.storage?.persist?.();
    await load(); say(''); render();
  } catch (err) {
    say('Не скачано: ' + err.message);
    btn.disabled = false; btn.textContent = 'Скачать';
  }
}
async function remove(id) {
  await db('readwrite', s => s.delete(id));
  await load(); say(''); render();
}

async function play(i) {
  if (!queue[i]) return;
  const my = ++token;
  pos = i;
  const track = saved.find(s => s.id === queue[i].id) || queue[i];
  audio.pause(); audio.removeAttribute('src');
  nowUrls.forEach(URL.revokeObjectURL); nowUrls = [];
  let art = track.thumb;
  if (track.cover) nowUrls.push(art = URL.createObjectURL(track.cover));
  $('mini').hidden = false;
  $('cover').src = art || '';
  $('t').textContent = track.title;
  $('a').textContent = track.artist || '';
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title, artist: track.artist || '',
    artwork: art ? [{src: art, sizes: '512x512'}] : []
  });
  try {
    let src;
    if (track.audio) nowUrls.push(src = URL.createObjectURL(track.audio));
    else src = (await stream(track.id)).url;
    if (my !== token) return;
    audio.src = src;
    await audio.play().catch(() => say('Нажмите ▶, чтобы начать.'));
    const n = queue[i + 1];
    if (n && !saved.some(s => s.id === n.id)) stream(n.id).catch(() => {});
  } catch (err) { if (my === token) say(err.message); }
}
const toggle = () => audio.paused ? audio.play().catch(() => {}) : audio.pause();
const next = () => play(pos + 1);
const prev = () => audio.currentTime > 3 || !pos ? audio.currentTime = 0 : play(pos - 1);
$('pp').onclick = toggle; $('next').onclick = next; $('prev').onclick = prev;
audio.onended = next;
audio.onplay = () => { $('pp').textContent = '⏸'; say(''); };
audio.onpause = () => $('pp').textContent = '▶';
audio.ontimeupdate = () => {
  if (!isFinite(audio.duration)) return;
  $('seek').value = audio.currentTime / audio.duration * 100;
  navigator.mediaSession?.setPositionState?.({
    duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: audio.playbackRate
  });
};
$('seek').oninput = e => { if (isFinite(audio.duration)) audio.currentTime = e.target.value / 100 * audio.duration; };
for (const [name, fn] of Object.entries({
  play: () => audio.play(), pause: () => audio.pause(), nexttrack: next, previoustrack: prev,
  seekto: d => audio.currentTime = d.seekTime
})) navigator.mediaSession?.setActionHandler(name, fn);

function show(t) {
  tab = t; say('');
  $('tabS').classList.toggle('on', t === 'S');
  $('tabO').classList.toggle('on', t === 'O');
  $('form').hidden = $('cfg').hidden = t === 'O';
  render();
}
$('tabS').onclick = () => show('S');
$('tabO').onclick = () => show('O');
$('api').value = localStorage.getItem('api') || '';
$('api').onchange = e => { localStorage.setItem('api', e.target.value.trim().replace(/\/+$/, '')); resolved = {}; };
load().then(() => show(navigator.onLine ? 'S' : 'O'));
navigator.serviceWorker?.register('sw.js');
