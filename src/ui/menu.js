// All menu screens as plain HTML. main.js decides which screen is showing; this file just
// draws them and reports clicks back through the `on` handlers.

const $ = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const MAPS = [
  { id: 'green', name: 'Green Field', desc: '5 long lines: huge gaps, step-ups, hips and a mesa drop', available: true },
  { id: 'canyon', name: 'Canyon Jump', desc: '5 long lines: huge canyon gaps, a mesa launch and the riverbed', available: true },
  { id: 'snow', name: 'Snow Mountain', desc: '5 long lines: shelf drops, crevasses and huge gaps', available: true },
  { id: 'freeway', name: 'Unfinished Freeway', desc: '5 raised lines over a city: missing spans, live traffic below', available: true },
];

export function createUI(on) {
  const root = document.getElementById('ui');
  const screens = {};
  const add = (name, el) => { screens[name] = el; root.appendChild(el); return el; };

  // ---------------------------------------------------------------- name
  const nameEl = add('name', $(`
    <div class="screen center">
      <div class="card narrow">
        <div class="eyebrow">Rally Park</div>
        <h1>Pick a driver name</h1>
        <p class="muted">Your friends will see this when you play online.</p>
        <input id="name-input" maxlength="16" placeholder="Name" autocomplete="off" spellcheck="false" />
        <div class="err" id="name-err"></div>
        <button class="btn primary wide" id="name-go">Continue</button>
      </div>
    </div>`));
  const nameInput = nameEl.querySelector('#name-input');
  const submitName = () => {
    const v = nameInput.value.trim().replace(/\s+/g, ' ');
    const err = nameEl.querySelector('#name-err');
    if (v.length < 2) { err.textContent = 'At least 2 characters'; return; }
    if (!/^[\w .-]+$/.test(v)) { err.textContent = 'Letters, numbers, spaces, - _ . only'; return; }
    err.textContent = '';
    on.name(v);
  };
  nameEl.querySelector('#name-go').onclick = submitName;
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitName(); e.stopPropagation(); });

  // ---------------------------------------------------------------- main menu
  const menuEl = add('menu', $(`
    <div class="screen left">
      <div class="menu-col">
        <div class="logo">RALLY<span>PARK</span></div>
        <button class="driver" id="m-name" title="Change name"><span class="muted">Driver</span> <b id="m-name-v"></b> <span class="edit">edit</span></button>
        <div class="stack">
          <button class="btn primary" id="m-play">Play</button>
          <button class="btn" id="m-garage">Car <span class="sub" id="m-car"></span></button>
          <button class="btn" id="m-settings">Settings</button>
        </div>
      </div>
    </div>`));
  menuEl.querySelector('#m-play').onclick = () => on.go('maps');
  menuEl.querySelector('#m-garage').onclick = () => on.go('garage');
  menuEl.querySelector('#m-settings').onclick = () => on.go('settings');
  menuEl.querySelector('#m-name').onclick = () => on.go('name');

  // ---------------------------------------------------------------- map select
  const mapsEl = add('maps', $(`
    <div class="screen center dim">
      <button class="back corner" data-back>‹ Back</button>
      <div class="wide-col">
        <div class="card-head"><h2>Choose a map</h2></div>
        <div class="maps" style="--n: ${MAPS.length}">${MAPS.map((m) => `
          <button class="mapcard ${m.available ? '' : 'locked'}" data-map="${m.id}" ${m.available ? '' : 'disabled'}>
            <div class="thumb" data-thumb="${m.id}">${m.available ? '' : '<span>Soon</span>'}</div>
            <div class="mc-name">${esc(m.name)}</div>
            <div class="mc-desc muted">${esc(m.desc)}</div>
          </button>`).join('')}
        </div>
      </div>
    </div>`));
  mapsEl.querySelectorAll('[data-map]').forEach((b) => { b.onclick = () => on.play(b.dataset.map); });

  // ---------------------------------------------------------------- garage (3D preview is drawn behind this)
  const garageEl = add('garage', $(`
    <div class="screen garage">
      <button class="back corner" data-back>‹ Back</button>
      <div class="g-info">
        <div class="eyebrow">Car</div>
        <div class="g-name" id="g-name"></div>
        <div class="muted g-desc" id="g-desc"></div>
        <div class="g-facts" id="g-facts"></div>
        <div class="g-stats" id="g-stats"></div>
      </div>
      <div class="g-bottom">
        <button class="arrow" id="g-prev" aria-label="Previous">‹</button>
        <button class="btn primary" id="g-select">Select</button>
        <button class="arrow" id="g-next" aria-label="Next">›</button>
        <div class="count" id="g-count"></div>
      </div>
    </div>`));
  garageEl.querySelector('#g-prev').onclick = () => on.garageStep(-1);
  garageEl.querySelector('#g-next').onclick = () => on.garageStep(1);
  garageEl.querySelector('#g-select').onclick = () => on.garageSelect();

  // ---------------------------------------------------------------- settings
  const setEl = add('settings', $(`
    <div class="screen center dim">
      <div class="card narrow">
        <div class="card-head"><h2>Settings</h2><button class="back" data-back>Done</button></div>
        <div class="row"><span>Graphics</span><div class="seg" id="s-quality"><button data-v="low">Low</button><button data-v="high">High</button></div></div>
        <div class="row"><span>Sound</span><div class="seg" id="s-sound"><button data-v="off">Off</button><button data-v="on">On</button></div></div>
        <div class="row"><span>Chat</span><div class="seg" id="s-chat"><button data-v="off">Off</button><button data-v="on">On</button></div></div>
        <div class="row"><span>Show FPS</span><div class="seg" id="s-fps"><button data-v="off">Off</button><button data-v="on">On</button></div></div>
        <p class="muted small" id="s-note"></p>
        <div class="s-id" id="s-id" hidden><span>Your player ID</span><code id="s-pid"></code><button id="s-copy">Copy</button><em id="s-admin" hidden>Admin</em><em id="s-mod" hidden>Mod</em></div>
      </div>
    </div>`));
  const seg = (id, cb) => setEl.querySelectorAll(`#${id} button`).forEach((b) => { b.onclick = () => cb(b.dataset.v); });
  seg('s-quality', (v) => on.setting('quality', v));
  seg('s-sound', (v) => on.setting('sound', v));
  seg('s-fps', (v) => on.setting('fps', v));
  seg('s-chat', (v) => on.setting('chat', v));
  setEl.querySelector('#s-copy').onclick = (e) => {
    const t = setEl.querySelector('#s-pid').textContent;
    navigator.clipboard?.writeText(t).then(() => { e.target.textContent = 'Copied'; setTimeout(() => { e.target.textContent = 'Copy'; }, 1500); }, () => {});
  };

  // ---------------------------------------------------------------- pause: just car, line, main menu
  const pauseEl = add('paused', $(`
    <div class="screen left pause-bg">
      <div class="menu-col">
        <div><div class="eyebrow">Paused</div><div class="lobby" id="p-lobby"></div></div>
        <div class="stack">
          <button class="btn" id="p-car">Car <span class="sub" id="p-car-v"></span></button>
          <button class="btn" id="p-line">Line</button>
          <button class="btn" id="p-menu">Main menu</button>
        </div>
        <div class="controls" id="p-keys"></div>
        <div class="keyhint"><kbd>Esc</kbd> back to driving</div>
      </div>
    </div>`));
  const keyList = (freeride) => [
    ['W A S D', 'drive'], ['Space', 'handbrake'], ['W W / S S', 'front / back flip (double-tap in the air)'], ['A A / D D', 'barrel roll (double-tap in the air)'], ['W S / A D', 'tilt in the air'],
    ['R', freeride ? 'reset the car' : 'restart the line'], ['E', 'horn'], ['C', 'camera'], ['Drag', 'look around'], ['T', 'chat'], ['Shift', 'nitro (free roam and races, not timed runs)'],
    ...(freeride ? [] : [['Tab', 'line times'], ['G', 'ghost on / off']]), ['M', 'mute'],
  ].map(([k, v]) => `<kbd>${k}</kbd><span>${v}</span>`).join('');
  pauseEl.querySelector('#p-keys').innerHTML = keyList(false);
  pauseEl.querySelector('#p-car').onclick = () => on.go('garage');
  pauseEl.querySelector('#p-line').onclick = () => on.go('lines');
  pauseEl.querySelector('#p-menu').onclick = () => on.go('menu');

  // ---------------------------------------------------------------- lines (the camera flies over each one)
  const LEVELS = { easy: ['Easy', '#3fbf5f', '●'], medium: ['Medium', '#3b8dff', '■'], hard: ['Hard', '#111', '◆'], pro: ['Pro', '#111', '◆◆'] };
  const linesEl = add('lines', $(`
    <div class="screen lines-screen">
      <button class="back corner" data-back>‹ Back</button>
      <div class="l-info">
        <div class="eyebrow">Line</div>
        <div class="l-level" id="l-level"></div>
        <div class="g-name" id="l-name"></div>
        <div class="muted g-desc" id="l-desc"></div>
        <div class="g-facts" id="l-facts"></div>
        <div class="l-cars" id="l-cars"></div>
        <div class="l-board" id="l-board"></div>
      </div>
      <div class="g-bottom">
        <button class="arrow" id="l-prev" aria-label="Previous">‹</button>
        <button class="btn primary" id="l-ride">Ride this line</button>
        <button class="arrow" id="l-next" aria-label="Next">›</button>
        <div class="count" id="l-count"></div>
        <button class="btn race-btn" id="l-race">🏁 Host a race on this line</button>
      </div>
    </div>`));
  linesEl.querySelector('#l-prev').onclick = () => on.lineStep(-1);
  linesEl.querySelector('#l-next').onclick = () => on.lineStep(1);
  linesEl.querySelector('#l-ride').onclick = () => on.lineRide();
  linesEl.querySelector('#l-race').onclick = () => on.hostRace();

  root.querySelectorAll('[data-back]').forEach((b) => { b.onclick = () => on.back(); });

  // ---------------------------------------------------------------- api
  let current = null;
  return {
    show(name) {
      current = name;
      for (const [k, el] of Object.entries(screens)) el.classList.toggle('active', k === name);
      document.body.classList.toggle('in-menu', name !== null);
      document.body.classList.toggle('lines-open', name === 'lines');
      if (name === 'name') setTimeout(() => nameInput.focus(), 50);
      const first = screens[name]?.querySelector('.btn.primary, .mapcard:not([disabled])');
      if (name !== 'name' && first) setTimeout(() => first.focus({ preventScroll: true }), 30);
    },
    get current() { return current; },
    setName(n) { menuEl.querySelector('#m-name-v').textContent = n; nameInput.value = n; },
    setCarName(n) { menuEl.querySelector('#m-car').textContent = n; pauseEl.querySelector('#p-car-v').textContent = n; },
    setMapName() {},
    setFreeride(on) { pauseEl.querySelector('#p-keys').innerHTML = keyList(on); },
    setLobby(t) { pauseEl.querySelector('#p-lobby').textContent = t; },
    setMapThumb(id, url) { const t = mapsEl.querySelector(`[data-thumb="${id}"]`); if (t) t.style.backgroundImage = `url(${url})`; },
    setSettings({ quality, sound, fps, chat, note, pid, admin, mod }) {
      setEl.querySelector('#s-mod').hidden = !mod;
      setEl.querySelector('#s-id').hidden = !pid;                    // (your online ID: for making you an admin)
      setEl.querySelector('#s-pid').textContent = pid || '';
      setEl.querySelector('#s-admin').hidden = !admin;
      const mark = (id, v) => setEl.querySelectorAll(`#${id} button`).forEach((b) => b.classList.toggle('on', b.dataset.v === v));
      mark('s-quality', quality); mark('s-sound', sound); mark('s-fps', fps); mark('s-chat', chat);
      setEl.querySelector('#s-note').textContent = note || '';
    },
    setLine(line, i, n) {
      const [lv, col, icon] = LEVELS[line.level] || LEVELS.easy;
      linesEl.querySelector('#l-level').innerHTML = `<span class="lv-icon" style="color:${col}">${icon}</span>${lv}`;
      linesEl.querySelector('#l-name').textContent = line.name;
      linesEl.querySelector('#l-desc').textContent = line.desc;
      linesEl.querySelector('#l-count').textContent = `${i + 1} / ${n}`;
      linesEl.querySelector('#l-facts').innerHTML =
        `<div><b>${line.length >= 1000 ? (line.length / 1000).toFixed(1) + ' km' : line.length + ' m'}</b><span>${line.closed ? 'lap' : 'length'}</span></div><div><b>${line.jumps}</b><span>jumps</span></div>`;
      const cars = line.carNames ? line.carNames.slice(0, 4).join(' · ') + (line.carNames.length > 4 ? ` +${line.carNames.length - 4} more` : '') : 'Any car';
      linesEl.querySelector('#l-cars').innerHTML = `<div class="eyebrow">Recommended cars</div><div>${esc(cars)}</div>`;
    },
    setHostBtn(text, enabled = true) { const b = linesEl.querySelector('#l-race'); if (b.textContent !== text) b.textContent = text; b.hidden = false; b.disabled = !enabled; },
    setLineBoard(html) { linesEl.querySelector('#l-board').innerHTML = html; },
    setGarage(def, i, n, selected) {
      garageEl.querySelector('#g-name').textContent = def.name;
      garageEl.querySelector('#g-desc').textContent = def.desc;
      garageEl.querySelector('#g-count').textContent = `${i + 1} / ${n}`;
      const f = def.facts;
      garageEl.querySelector('#g-facts').innerHTML =
        `<div><b>${f.top}</b><span>km/h top</span></div><div><b>${f.zeroTo100}s</b><span>0–100</span></div><div><b>${f.drive}</b><span>drive</span></div>`;
      garageEl.querySelector('#g-stats').innerHTML = '<div class="g-same">Every car has the same speed, grip and handling. Pick the one you like the look of.</div>';
      const sel = garageEl.querySelector('#g-select');
      sel.textContent = selected ? 'Selected' : 'Select';
      sel.classList.toggle('done', selected);
    },
  };
}
