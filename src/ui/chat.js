// Chat box (top left, under the Menu button). T or Enter opens it, Enter sends to everyone online
// on every map, Esc closes it. New messages show for a while and then fade; they all come back
// while the box is open. Everything is shown as plain text (never as HTML).

const MAX_LEN = 100;        // characters per message
const KEEP = 30;            // messages kept
const SHOW = 6;             // shown while the box is closed
const FADE = 14000;         // ms before a message fades (box closed)
const GAP = 1600;           // ms between your messages (the database rules allow one every 1.5 s)

export class Chat {
  // send(text): send a message · onOpen/onClose: when typing starts / stops · mapName(id) -> name
  constructor({ send, onOpen = () => {}, onClose = () => {}, mapName = () => '', myMap = null }) {
    Object.assign(this, { send, onOpen, onClose, mapName, myMap });
    this.lines = [];
    this.lastSent = 0;
    this.enabled = localStorage.getItem('rp-chat') !== 'off';
    this.canSend = false;            // (only while you're online)
    this.el = document.getElementById('chat');
    this.el.innerHTML = '<div class="ch-log"></div><form class="ch-form" hidden><input class="ch-input" maxlength="' + MAX_LEN
      + '" autocomplete="off" spellcheck="false" placeholder="Say something to everyone online…"><span class="ch-tip">Enter send · Esc close</span></form>';
    this.log = this.el.querySelector('.ch-log');
    this.form = this.el.querySelector('.ch-form');
    this.input = this.el.querySelector('.ch-input');
    this.form.addEventListener('submit', (e) => { e.preventDefault(); this.submit(); });
    this.input.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); }
      e.stopPropagation();                               // (typing never drives the car)
    });
    this.input.addEventListener('blur', () => { if (this.typing) setTimeout(() => this.close(), 0); });
    this.el.hidden = !this.enabled;
  }

  get typing() { return !this.form.hidden; }

  open() {
    if (!this.enabled) return false;
    if (!this.canSend) { this.system('Chat works when you’re online'); return false; }
    this.form.hidden = false;
    this.el.classList.add('open');
    this.input.value = '';
    this.input.focus();
    this.render();
    this.onOpen();
    return true;
  }

  close() {
    if (!this.typing) return;
    this.form.hidden = true;
    this.el.classList.remove('open');
    this.input.blur();
    this.render();
    this.onClose();
  }

  submit() {
    const text = this.input.value.replace(/\s+/g, ' ').trim().slice(0, MAX_LEN);
    if (!text) { this.close(); return; }
    const now = performance.now();
    if (now - this.lastSent < GAP) { this.system('Slow down a little'); return; }
    this.lastSent = now;
    this.send(text);
    this.add({ name: 'You', text, me: true });
    this.close();
  }

  // a message from someone: { name, text, map }
  add({ name, text, map = null, me = false }) {
    if (!this.enabled) return;
    this.lines.push({ name, text, where: map && map !== this.myMap ? this.mapName(map) : '', me, at: performance.now() });
    if (this.lines.length > KEEP) this.lines.shift();
    this.render();
  }
  system(text) { this.lines.push({ text, sys: true, at: performance.now() }); if (this.lines.length > KEEP) this.lines.shift(); this.render(); }

  setEnabled(on) {
    this.enabled = on;
    localStorage.setItem('rp-chat', on ? 'on' : 'off');
    this.el.hidden = !on;
    if (!on) this.close();
  }

  render() {
    const now = performance.now(), open = this.typing;
    const list = open ? this.lines.slice(-8) : this.lines.slice(-SHOW).filter((l) => now - l.at < FADE + 1000);
    this.log.replaceChildren(...list.map((l) => {
      const row = document.createElement('div');
      row.className = 'ch-line' + (l.sys ? ' sys' : '') + (l.me ? ' me' : '');
      if (!open) row.style.animationDelay = Math.max(0, FADE - (now - l.at)) + 'ms';     // (fades out by itself: see style.css)
      if (!l.sys) {
        const b = document.createElement('b'); b.textContent = l.name; row.append(b);
        if (l.where) { const w = document.createElement('i'); w.textContent = l.where; row.append(w); }
      }
      row.append(document.createTextNode(l.text));
      return row;
    }));
  }
}
