import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile } from '@ffmpeg/util';
import './style.css';

const CORE_URL = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/ffmpeg-core.js';
const WASM_URL = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/ffmpeg-core.wasm';

const PALETTE = ['#2563eb', '#059669', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4f46e5'];

let sources = []; // дорожки: каждый файл = одна дорожка
let fragments = []; // выходная последовательность (порядок = порядок в массиве)
let selectedSourceId = null;
let selectedFragmentId = null;
let ffmpeg = null;
let ffmpegLoaded = false;
let ffmpegLoading = false;
let logLines = [];
let previewMode = null; // 'trim' | 'timeline'
let timelineIndex = 0;
let uidCounter = 1;

const uid = () => `id-${Date.now()}-${uidCounter++}`;
const $ = (id) => document.getElementById(id);
const fmt = (s) => {
  if (s == null || !isFinite(s)) return '—';
  const m = Math.floor(s / 60);
  const sec = s - m * 60;
  return `${m}:${sec.toFixed(2).padStart(5, '0')}`;
};
const fmtSize = (b) => {
  if (b > 1024 ** 3) return (b / 1024 ** 3).toFixed(2) + ' ГБ';
  if (b > 1024 ** 2) return (b / 1024 ** 2).toFixed(1) + ' МБ';
  return (b / 1024).toFixed(0) + ' КБ';
};
const extOf = (name) => {
  const m = name.toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  return m ? m[1] : 'mp4';
};
const kindOf = (file) => (file.type.startsWith('audio') ? 'audio' : 'video');
const getSource = (id) => sources.find((s) => s.id === id);
const getFragment = (id) => fragments.find((f) => f.id === id);

function log(msg) {
  logLines.push(msg);
  const el = $('log');
  if (el) {
    el.textContent = logLines.slice(-300).join('\n');
    el.scrollTop = el.scrollHeight;
  }
}

function buildUI() {
  $('app').innerHTML = `
    <header class="top">
      <div>
        <h1>🎬 Lossless Editor <span class="badge">без перекодирования · -c copy</span></h1>
        <div class="subtitle">
          Обрезайте видео и звук в любом месте, собирайте фрагменты с нескольких дорожек
          в произвольном порядке и экспортируйте <b>точно в исходном качестве</b> —
          FFmpeg работает в режиме потокового копирования (<code>-c copy</code>), без перекодирования.
        </div>
      </div>
      <button class="success" id="btnExportTop">⬇ Экспорт</button>
    </header>

    <div class="grid">
      <section class="panel">
        <h2>Дорожки (исходные файлы)</h2>
        <div class="dropzone" id="dropzone">
          📁 Перетащите файлы сюда или нажмите для выбора<br>
          <span class="hint">MP4, WebM, MOV, MKV, MP3, WAV, M4A… Каждый файл — отдельная дорожка.</span>
          <input type="file" id="fileInput" multiple accept="video/*,audio/*,.mkv,.mov,.mp4,.webm,.mp3,.wav,.m4a,.ogg,.flac" />
        </div>
        <div id="tracksList"></div>
        <div class="note" style="margin-top:10px">
          💡 Для lossless-экспорта все файлы должны иметь <b>одинаковые кодеки</b>
          (например, все H.264 + AAC в MP4). Смешивание разных кодеков через <code>-c copy</code> невозможно —
          FFmpeg сообщит об ошибке. Качество при этом не теряется никогда.
        </div>
      </section>

      <section class="panel">
        <h2>Предпросмотр и обрезка</h2>
        <video id="preview" controls playsinline preload="metadata"></video>
        <div id="trimEditor"></div>
        <div class="btn-row">
          <button id="btnPlayTrim">▶ Прослушать фрагмент</button>
          <button id="btnPlayTimeline">▶ Прослушать всю склейку</button>
          <button id="btnStop">⏹ Стоп</button>
        </div>
        <div class="note" style="margin-top:8px">
          ⚠️ Обрезка без перекодирования выполняется <b>по ключевым кадрам</b> — точность до ~кадрового уровня
          зависит от GOP исходника. Это плата за 100% сохранение качества. Для точной покадровой обрезки
          потребовалось бы перекодирование, что вы запретили.
        </div>
      </section>
    </div>

    <section class="panel timeline-wrap">
      <h2>Выходная последовательность (склейка)</h2>
      <div class="hint">Перетаскивайте блоки мышью, чтобы менять порядок. Кнопки ←/→ — точная перестановка. Каждый блок — фрагмент с любой дорожки.</div>
      <div class="timeline" id="timeline"></div>
      <div class="stats" id="stats"></div>
      <div class="btn-row">
        <button id="btnClear">🗑 Очистить склейку</button>
      </div>
    </section>

    <section class="panel" style="margin-top:16px">
      <h2>Экспорт (lossless, -c copy)</h2>
      <div class="export-row">
        <input type="text" id="outputName" value="output.mp4" />
        <button class="success" id="btnExport">⬇ Экспорт без перекодирования</button>
      </div>
      <progress id="progress" value="0" max="100" style="display:none"></progress>
      <div class="note" id="exportStatus"></div>
      <div id="downloadArea"></div>
      <h3>Лог FFmpeg</h3>
      <div class="log" id="log">Лог пуст. FFmpeg загрузится при первом экспорте (~30 МБ, нужен интернет для CDN ядра).</div>
    </section>
  `;
}

function renderTracks() {
  const el = $('tracksList');
  if (!sources.length) {
    el.innerHTML = '<div class="note" style="margin-top:10px">Файлов пока нет. Добавьте видео/аудио — каждый станет дорожкой.</div>';
    return;
  }
  el.innerHTML = sources.map((s, i) => `
    <div class="track ${s.id === selectedSourceId ? 'selected' : ''}" data-id="${s.id}">
      <div class="name"><span style="color:${s.color}">●</span> Дорожка ${i + 1}: ${escapeHtml(s.name)}</div>
      <div class="meta">
        ${s.kind === 'audio' ? '🔊 аудио' : '🎥 видео'} · ${fmtSize(s.size)} · длительность: ${s.duration != null ? fmt(s.duration) : 'неизвестна (контейнер не поддерживается браузером)'}<br>
        ${s.codecInfo ? `Кодек: ${escapeHtml(s.codecInfo)}` : 'Кодек: определится при экспорте'}
      </div>
      <div class="actions">
        <button class="small" data-act="select">✂ Обрезать</button>
        <button class="small" data-act="add-whole">＋ Весь файл в склейку</button>
        ${s.duration == null ? '<button class="small" data-act="probe">🔍 Длительность (FFmpeg)</button>' : ''}
        <button class="small danger" data-act="delete">✕</button>
      </div>
    </div>
  `).join('');

  el.querySelectorAll('.track').forEach((node) => {
    const id = node.dataset.id;
    node.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const act = btn.dataset.act;
        if (act === 'select') selectSource(id);
        if (act === 'add-whole') addWholeFile(id);
        if (act === 'delete') deleteSource(id);
        if (act === 'probe') probeDuration(id);
      });
    });
    node.addEventListener('click', () => selectSource(id));
  });
}

function renderTrimEditor() {
  const el = $('trimEditor');
  const s = getSource(selectedSourceId);
  if (!s) {
    el.innerHTML = '<div class="note" style="margin-top:10px">Выберите дорожку, чтобы задать точки обрезки (In / Out).</div>';
    return;
  }
  const dur = s.duration ?? 0;
  const hasDur = s.duration != null;
  el.innerHTML = `
    <h3>Обрезка: ${escapeHtml(s.name)}</h3>
    <div class="trim-row">
      <div class="field">
        <label>Начало (In), секунды</label>
        <input type="number" id="trimStartNum" step="any" min="0" max="${dur || ''}" value="${s.trimStart}" placeholder="0" />
        <input type="range" id="trimStartRange" step="any" min="0" max="${dur}" value="${s.trimStart}" ${hasDur && dur > 0 ? '' : 'disabled'} />
        <div class="slider-labels"><span>0</span><span>${hasDur ? fmt(dur) : '?'}</span></div>
      </div>
      <div class="field">
        <label>Конец (Out), секунды</label>
        <input type="number" id="trimEndNum" step="any" min="0" max="${dur || ''}" value="${s.trimEnd ?? ''}" placeholder="длительность" />
        <input type="range" id="trimEndRange" step="any" min="0" max="${dur}" value="${s.trimEnd ?? 0}" ${hasDur && dur > 0 ? '' : 'disabled'} />
        <div class="slider-labels"><span>0</span><span>${hasDur ? fmt(dur) : '?'}</span></div>
      </div>
    </div>
    ${hasDur && s.kind === 'video' ? `<div class="keyframe-map"><div class="keyframe-rail" id="keyframeRail">${(s.keyframes || []).map((t) => `<i title="Ключевой кадр ${fmt(t)}" style="left:${Math.max(0, Math.min(100, t / dur * 100))}%"></i>`).join('')}</div><div class="hint" id="keyframeHint">${s.keyframes ? `${s.keyframes.length} ключевых кадров отмечено точками` : 'Чтобы увидеть места возможной обрезки без перекодирования, найдите ключевые кадры.'}</div></div>` : ''}
    <div class="note">Введите секунды (например, 12.5) или задайте точку ползунком. Фрагмент: <b id="fragDurLabel">${fmt((s.trimEnd ?? 0) - s.trimStart)}</b></div>
    <div class="btn-row">
      ${hasDur && s.kind === 'video' ? '<button id="btnKeyframes">🔎 Найти ключевые кадры</button>' : ''}
      <button id="btnSetIn">⏺ In по позиции воспроизведения</button>
      <button id="btnSetOut">⏺ Out по позиции воспроизведения</button>
      <button id="btnResetTrim">↺ Сбросить (весь файл)</button>
    </div>
    <div class="btn-row"><button class="primary" id="btnAddFragment">＋ Добавить фрагмент в склейку</button></div>
  `;

  const refresh = () => {
    const startRange = $('trimStartRange');
    const endRange = $('trimEndRange');
    if (hasDur) {
      startRange.value = String(Math.min(s.trimStart, dur));
      endRange.value = String(Math.min(s.trimEnd, dur));
    }
    $('fragDurLabel').textContent = fmt(s.trimEnd - s.trimStart);
  };
  const commitInput = (which) => {
    const input = $(which === 'start' ? 'trimStartNum' : 'trimEndNum');
    if (input.value.trim() === '' || !Number.isFinite(Number(input.value))) return;
    let value = Math.max(0, Number(input.value));
    if (hasDur) value = Math.min(value, dur);
    if (which === 'start') {
      s.trimStart = Math.min(value, Math.max(0, s.trimEnd - 0.000001));
      input.value = String(s.trimStart);
    } else {
      s.trimEnd = Math.max(value, s.trimStart + 0.000001);
      if (hasDur) s.trimEnd = Math.min(s.trimEnd, dur);
      input.value = String(s.trimEnd);
    }
    refresh();
  };
  $('trimStartNum').addEventListener('change', () => commitInput('start'));
  $('trimEndNum').addEventListener('change', () => commitInput('end'));
  $('trimStartRange').addEventListener('input', (e) => {
    s.trimStart = Math.min(Number(e.target.value), Math.max(0, s.trimEnd - 0.000001));
    $('trimStartNum').value = String(s.trimStart);
    refresh();
  });
  $('trimEndRange').addEventListener('input', (e) => {
    s.trimEnd = Math.max(Number(e.target.value), s.trimStart + 0.000001);
    $('trimEndNum').value = String(s.trimEnd);
    refresh();
  });
  const setMarker = (which) => {
    const v = $('preview');
    if (!v.currentSrc || v.readyState < 1 || v.currentSrc !== new URL(s.url, location.href).href) {
      alert('Сначала выберите эту дорожку и дождитесь загрузки предпросмотра.');
      return;
    }
    let time = Math.max(0, v.currentTime);
    if (hasDur) time = Math.min(time, dur);
    if (which === 'start') {
      s.trimStart = Math.min(time, Math.max(0, s.trimEnd - 0.000001));
      $('trimStartNum').value = String(s.trimStart);
    } else {
      s.trimEnd = Math.max(time, s.trimStart + 0.000001);
      if (hasDur) s.trimEnd = Math.min(s.trimEnd, dur);
      $('trimEndNum').value = String(s.trimEnd);
    }
    refresh();
  };
  $('btnKeyframes')?.addEventListener('click', () => scanKeyframes(s));
  $('btnSetIn').addEventListener('click', () => setMarker('start'));
  $('btnSetOut').addEventListener('click', () => setMarker('end'));
  $('btnResetTrim').addEventListener('click', () => {
    s.trimStart = 0;
    if (hasDur) s.trimEnd = dur;
    $('trimStartNum').value = '0';
    $('trimEndNum').value = hasDur ? String(dur) : '';
    refresh();
  });
  $('btnAddFragment').addEventListener('click', () => {
    commitInput('start'); commitInput('end'); addFragmentFromTrim();
  });
}

function renderTimeline() {
  const el = $('timeline');
  if (!fragments.length) {
    el.innerHTML = '<div class="timeline-empty">Склейка пуста. Обрежьте фрагмент и нажмите «Добавить фрагмент в склейку» — или добавьте весь файл с дорожки.</div>';
  } else {
    el.innerHTML = fragments.map((f, i) => {
      const s = getSource(f.sourceId);
      const color = s ? s.color : '#555';
      const dur = f.end - f.start;
      const width = Math.max(140, Math.min(320, dur * 18));
      return `
        <div class="frag ${f.id === selectedFragmentId ? 'selected' : ''}" draggable="true" data-id="${f.id}" style="background:${color}; width:${width}px">
          <div class="num">${i + 1}</div>
          <div class="frag-title">${s ? escapeHtml(s.name) : '?'}</div>
          <div class="frag-time">${fmt(f.start)} → ${fmt(f.end)}</div>
          <div class="frag-dur">длительность ${fmt(dur)}</div>
          <div class="frag-actions">
            <button data-act="left" title="Переместить влево">←</button>
            <button data-act="right" title="Переместить вправо">→</button>
            <button data-act="dup" title="Дублировать">⧉</button>
            <button data-act="del" title="Удалить">✕</button>
          </div>
        </div>
      `;
    }).join('');

    el.querySelectorAll('.frag').forEach((node) => {
      const id = node.dataset.id;
      node.addEventListener('click', (e) => {
        if (e.target.tagName === 'BUTTON') return;
        selectedFragmentId = id;
        renderTimeline();
      });
      node.querySelectorAll('button').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const act = btn.dataset.act;
          const idx = fragments.findIndex((f) => f.id === id);
          if (act === 'del') fragments.splice(idx, 1);
          if (act === 'dup') fragments.splice(idx + 1, 0, { ...fragments[idx], id: uid() });
          if (act === 'left' && idx > 0) [fragments[idx - 1], fragments[idx]] = [fragments[idx], fragments[idx - 1]];
          if (act === 'right' && idx < fragments.length - 1) [fragments[idx + 1], fragments[idx]] = [fragments[idx], fragments[idx + 1]];
          renderTimeline();
          renderStats();
        });
      });
      node.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', id);
        node.classList.add('dragging');
      });
      node.addEventListener('dragend', () => node.classList.remove('dragging'));
      node.addEventListener('dragover', (e) => e.preventDefault());
      node.addEventListener('drop', (e) => {
        e.preventDefault();
        const dragId = e.dataTransfer.getData('text/plain');
        if (!dragId || dragId === id) return;
        const from = fragments.findIndex((f) => f.id === dragId);
        const to = fragments.findIndex((f) => f.id === id);
        const [moved] = fragments.splice(from, 1);
        fragments.splice(to, 0, moved);
        renderTimeline();
        renderStats();
      });
    });
  }
  renderStats();
}

function renderStats() {
  const el = $('stats');
  if (!el) return;
  const total = fragments.reduce((a, f) => a + (f.end - f.start), 0);
  const tracksUsed = new Set(fragments.map((f) => f.sourceId)).size;
  el.innerHTML = `<span>Фрагментов: <b>${fragments.length}</b></span><span>Дорожек использовано: <b>${tracksUsed}</b></span><span>Итоговая длительность: <b>${fmt(total)}</b></span>`;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function selectSource(id) {
  selectedSourceId = id;
  const s = getSource(id);
  if (s) {
    const v = $('preview');
    v.src = s.url;
    v.currentTime = s.trimStart || 0;
  }
  renderTracks();
  renderTrimEditor();
}

function addFragmentFromTrim() {
  const s = getSource(selectedSourceId);
  if (!s) return alert('Выберите дорожку');
  if (!(s.trimEnd > s.trimStart)) return alert('Время окончания должно быть позже времени начала.');
  fragments.push({ id: uid(), sourceId: s.id, start: s.trimStart, end: s.trimEnd });
  renderTimeline();
}

function addWholeFile(sourceId) {
  const s = getSource(sourceId);
  if (!s) return;
  if (s.duration == null) return alert('Длительность неизвестна. Сначала определите её через FFmpeg или задайте обрезку вручную.');
  fragments.push({ id: uid(), sourceId: s.id, start: 0, end: s.duration });
  renderTimeline();
}

function deleteSource(id) {
  const s = getSource(id);
  if (!s) return;
  if (!confirm(`Удалить дорожку «${s.name}» и все её фрагменты из склейки?`)) return;
  URL.revokeObjectURL(s.url);
  sources = sources.filter((x) => x.id !== id);
  fragments = fragments.filter((f) => f.sourceId !== id);
  if (selectedSourceId === id) {
    selectedSourceId = sources[0]?.id ?? null;
    const v = $('preview');
    if (selectedSourceId) v.src = getSource(selectedSourceId).url; else v.removeAttribute('src'), v.load();
  }
  renderTracks();
  renderTrimEditor();
  renderTimeline();
}

async function addFiles(fileList) {
  const files = Array.from(fileList);
  for (const file of files) {
    const url = URL.createObjectURL(file);
    const duration = await getDuration(url, file);
    const s = {
      id: uid(),
      file,
      url,
      name: file.name,
      ext: extOf(file.name),
      size: file.size,
      kind: kindOf(file),
      duration,
      trimStart: 0,
      trimEnd: duration ?? 0,
      color: PALETTE[sources.length % PALETTE.length],
      codecInfo: null,
      keyframes: null,
    };
    sources.push(s);
    if (!selectedSourceId) selectedSourceId = s.id;
  }
  renderTracks();
  renderTrimEditor();
  if (selectedSourceId) {
    const v = $('preview');
    v.src = getSource(selectedSourceId).url;
  }
}

function getDuration(url, file) {
  return new Promise((resolve) => {
    const el = document.createElement(file.type.startsWith('audio') ? 'audio' : 'video');
    el.preload = 'metadata';
    el.src = url;
    const done = (v) => { el.removeAttribute('src'); el.load(); resolve(v); };
    el.onloadedmetadata = () => done(isFinite(el.duration) && el.duration > 0 ? el.duration : null);
    el.onerror = () => done(null);
    setTimeout(() => done(null), 8000);
  });
}

// ---------- Предпросмотр ----------
function waitSeek(video, time) {
  return new Promise((resolve) => {
    const onSeeked = () => { cleanup(); resolve(); };
    const onErr = () => { cleanup(); resolve(); };
    const timer = setTimeout(() => { cleanup(); resolve(); }, 3000);
    const cleanup = () => { clearTimeout(timer); video.removeEventListener('seeked', onSeeked); video.removeEventListener('error', onErr); };
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onErr);
    try { video.currentTime = time; } catch { cleanup(); resolve(); }
  });
}

async function playTrim() {
  const s = getSource(selectedSourceId);
  if (!s) return alert('Выберите дорожку');
  previewMode = 'trim';
  const v = $('preview');
  if (v.src !== s.url) v.src = s.url;
  await waitSeek(v, s.trimStart);
  v.play().catch(() => {});
}

async function playTimeline() {
  if (!fragments.length) return alert('Склейка пуста');
  previewMode = 'timeline';
  timelineIndex = 0;
  await playFragmentAt(0);
}

async function playFragmentAt(idx) {
  const f = fragments[idx];
  if (!f) { previewMode = null; return; }
  timelineIndex = idx;
  const s = getSource(f.sourceId);
  if (!s) return playFragmentAt(idx + 1);
  const v = $('preview');
  if (v.src !== s.url) v.src = s.url;
  await waitSeek(v, f.start);
  if (previewMode !== 'timeline') return;
  v.play().catch(() => {});
}

function stopPreview() {
  previewMode = null;
  $('preview').pause();
}

function setupPreviewHandlers() {
  const v = $('preview');
  v.addEventListener('timeupdate', async () => {
    if (previewMode === 'trim') {
      const s = getSource(selectedSourceId);
      if (s && v.currentTime >= s.trimEnd) { v.pause(); await waitSeek(v, s.trimStart); }
    } else if (previewMode === 'timeline') {
      const f = fragments[timelineIndex];
      if (f && v.currentTime >= f.end) {
        if (timelineIndex + 1 < fragments.length) await playFragmentAt(timelineIndex + 1);
        else { previewMode = null; v.pause(); }
      }
    }
  });
}

// ---------- FFmpeg ----------
async function ensureFFmpeg() {
  if (ffmpegLoaded) return ffmpeg;
  if (ffmpegLoading) {
    // ждём загрузки
    while (!ffmpegLoaded) await new Promise((r) => setTimeout(r, 300));
    return ffmpeg;
  }
  ffmpegLoading = true;
  $('exportStatus').textContent = 'Загрузка FFmpeg (ядро ~30 МБ с CDN)…';
  log('Загрузка FFmpeg…');
  ffmpeg = new FFmpeg();
  ffmpeg.on('log', ({ message }) => log(message));
  ffmpeg.on('progress', ({ progress }) => {
    const bar = $('progress');
    bar.style.display = 'block';
    bar.value = Math.round(progress * 100);
  });
  await ffmpeg.load({ coreURL: CORE_URL, wasmURL: WASM_URL });
  ffmpegLoaded = true;
  ffmpegLoading = false;
  $('exportStatus').textContent = 'FFmpeg готов.';
  log('FFmpeg готов.');
  return ffmpeg;
}

async function scanKeyframes(s) {
  const button = $('btnKeyframes');
  if (button) { button.disabled = true; button.textContent = '⏳ Анализ кадр за кадром…'; }
  try {
    const ff = await ensureFFmpeg();
    const memName = `keyframes_${s.id}.${s.ext}`;
    try { await ff.deleteFile(memName); } catch {}
    await ff.writeFile(memName, await fetchFile(s.file));
    const before = logLines.length;
    try {
      await ff.exec(['-i', memName, '-vf', "select='eq(pict_type,I)',showinfo", '-an', '-f', 'null', '-']);
    } catch (err) { log(`Кадровый анализ: ${err.message || err}`); }
    const text = logLines.slice(before).join('\n');
    const times = [...text.matchAll(/pts_time:\s*(-?[\d.]+)/g)].map((m) => Number(m[1])).filter((t) => Number.isFinite(t) && t >= 0 && (s.duration == null || t <= s.duration));
    s.keyframes = [...new Set(times.map((t) => Number(t.toFixed(4))))].sort((a, b) => a - b);
    try { await ff.deleteFile(memName); } catch {}
    renderTrimEditor();
    $('exportStatus').textContent = s.keyframes.length ? `Найдено ключевых кадров: ${s.keyframes.length}. Точки на шкале показывают кадры, к которым обычно привязывается stream-copy обрезка.` : 'Ключевые кадры не найдены; проверьте лог FFmpeg.';
  } catch (err) {
    $('exportStatus').textContent = `Не удалось просканировать ключевые кадры: ${err.message || err}`;
  } finally {
    const currentButton = $('btnKeyframes');
    if (currentButton) { currentButton.disabled = false; currentButton.textContent = '🔎 Найти ключевые кадры'; }
  }
}

async function probeSource(s) {
  const ff = await ensureFFmpeg();
  const memName = `probe_${s.id}.${s.ext}`;
  try { await ff.deleteFile(memName); } catch {}
  await ff.writeFile(memName, await fetchFile(s.file));
  const before = logLines.length;
  try { await ff.exec(['-i', memName]); } catch {}
  const text = logLines.slice(before).join('\n');
  const streams = [...text.matchAll(/Stream #\d+:\d+.*?:\s*(Video|Audio):\s*([a-zA-Z0-9_]+)/g)]
    .map((m) => `${m[1]}:${m[2]}`);
  s.codecInfo = streams.length ? streams.join(' + ') : 'не удалось определить';
  try { await ff.deleteFile(memName); } catch {}
  renderTracks();
  return s.codecInfo;
}

async function probeDuration(id) {
  const s = getSource(id);
  if (!s) return;
  $('exportStatus').textContent = `Определение длительности «${s.name}» через FFmpeg…`;
  const ff = await ensureFFmpeg();
  const memName = `probe_${s.id}.${s.ext}`;
  try { await ff.deleteFile(memName); } catch {}
  await ff.writeFile(memName, await fetchFile(s.file));
  const before = logLines.length;
  try { await ff.exec(['-i', memName]); } catch {}
  const text = logLines.slice(before).join('\n');
  const m = text.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
  if (m) {
    s.duration = parseInt(m[1]) * 3600 + parseInt(m[2]) * 60 + parseFloat(m[3]);
    s.trimStart = 0;
    s.trimEnd = s.duration;
  }
  try { await ff.deleteFile(memName); } catch {}
  $('exportStatus').textContent = s.duration != null ? `Длительность: ${fmt(s.duration)}` : 'Не удалось определить длительность';
  renderTracks();
  renderTrimEditor();
}

async function exportVideo() {
  if (!fragments.length) return alert('Склейка пуста — добавьте хотя бы один фрагмент');
  for (const f of fragments) {
    if (!(f.end > f.start)) return alert('Есть фрагмент с нулевой длительностью');
    if (!getSource(f.sourceId)) return alert('Есть фрагмент с удалённой дорожкой');
  }
  const btn = $('btnExport');
  btn.disabled = true;
  $('downloadArea').innerHTML = '';
  $('progress').style.display = 'block';
  $('progress').value = 0;
  try {
    const ff = await ensureFFmpeg();
    const firstSource = getSource(fragments[0].sourceId);
    const outExt = firstSource.ext || 'mp4';
    let outName = $('outputName').value.trim() || `output.${outExt}`;
    if (!outName.toLowerCase().endsWith('.' + outExt)) outName = outName.replace(/\.[a-z0-9]{2,5}$/i, '') + '.' + outExt;

    // Записываем исходники в MEMFS
    const uniqueSources = [...new Map(fragments.map((f) => [f.sourceId, getSource(f.sourceId)])).values()];
    const memNameBySource = new Map();
    for (const s of uniqueSources) {
      const memName = `src_${s.id}.${s.ext}`;
      memNameBySource.set(s.id, memName);
      try { await ff.deleteFile(memName); } catch {}
      $('exportStatus').textContent = `Запись в память: ${s.name} (${fmtSize(s.size)})…`;
      await ff.writeFile(memName, await fetchFile(s.file));
    }

    // Определение кодеков для предупреждения о несовместимости
    $('exportStatus').textContent = 'Определение кодеков…';
    const codecSet = new Set();
    for (const s of uniqueSources) {
      const info = await probeSource(s);
      codecSet.add(info);
      log(`Кодек ${s.name}: ${info}`);
    }
    if (codecSet.size > 1) {
      log('⚠️ ВНИМАНИЕ: кодеки исходников различаются. Склейка через -c copy может не сработать — нужны одинаковые кодеки.');
      $('exportStatus').textContent = '⚠️ Кодеки различаются — пробуем склейку, но она может не удаться. Для lossless нужны одинаковые кодеки.';
    }

    // Нарезка фрагментов потоковым копированием
    const fragNames = [];
    for (let i = 0; i < fragments.length; i++) {
      const f = fragments[i];
      const s = getSource(f.sourceId);
      const fragName = `frag_${i}.${s.ext}`;
      fragNames.push(fragName);
      try { await ff.deleteFile(fragName); } catch {}
      const dur = (f.end - f.start).toFixed(6);
      $('exportStatus').textContent = `Нарезка фрагмента ${i + 1}/${fragments.length}: ${fmt(f.start)} → ${fmt(f.end)} (без перекодирования)…`;
      $('progress').value = Math.round((i / fragments.length) * 80);
      const code = await ff.exec([
        '-ss', f.start.toFixed(6),
        '-i', memNameBySource.get(f.sourceId),
        '-t', dur,
        '-c', 'copy',
        '-avoid_negative_ts', 'make_zero',
        fragName,
      ]);
      if (code !== 0) throw new Error(`FFmpeg не смог нарезать фрагмент ${i + 1} (код ${code}). Проверьте кодеки.`);
    }

    // Склейка concat-демуксером, тоже -c copy
    $('exportStatus').textContent = 'Склейка фрагментов (concat, -c copy)…';
    $('progress').value = 85;
    const listContent = fragNames.map((n) => `file '${n}'`).join('\n') + '\n';
    try { await ff.deleteFile('list.txt'); } catch {}
    await ff.writeFile('list.txt', new TextEncoder().encode(listContent));
    try { await ff.deleteFile(outName); } catch {}
    const code = await ff.exec(['-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', outName]);
    if (code !== 0) throw new Error(`Склейка не удалась (код ${code}). Скорее всего, кодеки/контейнеры исходников различаются — для -c copy они должны совпадать.`);

    $('progress').value = 100;
    const data = await ff.readFile(outName);
    const blob = new Blob([data.buffer], { type: firstSource.kind === 'audio' ? 'audio/*' : 'video/*' });
    const url = URL.createObjectURL(blob);
    $('exportStatus').innerHTML = `✅ Готово! Файл <b>${escapeHtml(outName)}</b> собран без перекодирования — качество 1:1 как в исходниках.`;
    $('downloadArea').innerHTML = `<a class="download-link" href="${url}" download="${escapeHtml(outName)}">⬇ Скачать ${escapeHtml(outName)} (${fmtSize(blob.size)})</a>`;
    log(`✅ Экспорт завершён: ${outName}, ${fmtSize(blob.size)}`);
  } catch (err) {
    console.error(err);
    $('exportStatus').innerHTML = `❌ Ошибка экспорта: ${escapeHtml(err.message || err)}<br>Посмотрите лог FFmpeg ниже.`;
    log(`❌ Ошибка: ${err.message || err}`);
  } finally {
    btn.disabled = false;
  }
}

// ---------- Инициализация ----------
buildUI();
renderTracks();
renderTrimEditor();
renderTimeline();
setupPreviewHandlers();

$('dropzone').addEventListener('click', () => $('fileInput').click());
$('fileInput').addEventListener('change', (e) => addFiles(e.target.files));
['dragover', 'dragenter'].forEach((ev) => $('dropzone').addEventListener(ev, (e) => { e.preventDefault(); $('dropzone').classList.add('drag'); }));
['dragleave', 'drop'].forEach((ev) => $('dropzone').addEventListener(ev, (e) => { e.preventDefault(); $('dropzone').classList.remove('drag'); }));
$('dropzone').addEventListener('drop', (e) => addFiles(e.dataTransfer.files));

$('btnPlayTrim').addEventListener('click', playTrim);
$('btnPlayTimeline').addEventListener('click', playTimeline);
$('btnStop').addEventListener('click', stopPreview);
$('btnClear').addEventListener('click', () => { fragments = []; renderTimeline(); });
$('btnExport').addEventListener('click', exportVideo);
$('btnExportTop').addEventListener('click', () => { $('btnExport').scrollIntoView({ behavior: 'smooth' }); exportVideo(); });
