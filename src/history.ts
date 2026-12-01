/* History of the 108 tools (Grainwash, Mockup Gem): every project you make saves by itself, in this browser only
   (Ariel 2026-12-01: nothing on a server, only for people signed in to 108). A History pill opens a column on the
   left: the whole tool slides right and becomes a frame (8 px less at the top and the bottom), and your projects
   wait underneath it, newest first, a picture and a date each.

   One copy for every tool: what a project holds is the tool's (`data`, its file and a small picture), how it is kept
   and how the column looks and moves is here.

     const history = mountHistory({
       tool: 'grainwash', host: app, buttons: [pill],
       snapshot: () => ({ file, name, data: { params, aspect }, thumb: canvas }),   // null = nothing open
       onOpen: async (file, data, entry) => { ...open it... },
       onMove: (moving) => { ...keep the preview still while the frame moves... },
     });
     history.changed();   // after any edit (saves a moment later)
     history.fresh();     // a new file was opened: the next save is a new project
     history.freeze();    // it was exported: the next edit starts a new version (the exported one stays as it was)

   Storage: IndexedDB `108-history-<tool>`: `files` (each source file once, however many versions use it) and
   `projects` (settings + picture). When the browser runs out of room the oldest projects go first. */

import { account } from './account';
import { sound } from './sound';

export interface Snapshot {
  /** The file the project was made from (kept once, shared by its versions) */
  file: Blob;
  name: string;
  /** Everything the tool needs to set the project up again (plain JSON) */
  data: unknown;
  /** The picture in the column: drawn small from this */
  thumb: CanvasImageSource & { width: number; height: number };
}
export interface Entry {
  id: string;
  file: string;
  name: string;
  data: unknown;
  thumb: Blob;
  w: number;
  h: number;
  at: number;
}
export interface HistoryOptions {
  tool: string;
  /** The tool's frame: it slides right while the column is open */
  host: HTMLElement;
  /** The History pills (shown only to people signed in) */
  buttons: HTMLElement[];
  snapshot: () => Snapshot | null;
  /** Sets the project up again; return false (or throw) when it could not be opened */
  onOpen: (file: File, data: unknown, entry: Entry) => boolean | void | Promise<boolean | void>;
  /** true when the frame starts to move, false once it is still again */
  onMove?: (moving: boolean) => void;
}

const SAY = { title: 'History', note: 'Kept on this device only. It can disappear.', empty: 'Your projects save here as you work.' };
const THUMB = 360;
const LATER = 1200;

/* ---------- Storage ---------- */
function db(tool: string) {
  let opening: Promise<IDBDatabase> | null = null;
  const open = () => (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(`108-history-${tool}`, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('files');
      r.result.createObjectStore('projects', { keyPath: 'id' }).createIndex('at', 'at');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => { opening = null; reject(r.error); };
  }));
  const run = <T>(stores: string[], mode: IDBTransactionMode, fn: (tx: IDBTransaction) => IDBRequest | void) =>
    open().then((d) => new Promise<T>((resolve, reject) => {
      const tx = d.transaction(stores, mode);
      const req = fn(tx);
      tx.oncomplete = () => resolve((req ? req.result : undefined) as T);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  return {
    list: () => run<Entry[]>(['projects'], 'readonly', (tx) => tx.objectStore('projects').getAll()).then((a) => a.sort((x, y) => y.at - x.at)),
    file: (key: string) => run<{ blob: Blob; name: string } | undefined>(['files'], 'readonly', (tx) => tx.objectStore('files').get(key)),
    hasFile: (key: string) => run<number>(['files'], 'readonly', (tx) => tx.objectStore('files').count(key)).then((n) => n > 0),
    putFile: (key: string, blob: Blob, name: string) => run(['files'], 'readwrite', (tx) => { tx.objectStore('files').put({ blob, name }, key); }),
    put: (e: Entry) => run(['projects'], 'readwrite', (tx) => { tx.objectStore('projects').put(e); }),
    /** Drops a project, and its file when no other project uses it */
    drop: (e: Entry) => run(['projects', 'files'], 'readwrite', (tx) => {
      const projects = tx.objectStore('projects');
      projects.delete(e.id);
      const all = projects.getAll();
      all.onsuccess = () => { if (!(all.result as Entry[]).some((p) => p.id !== e.id && p.file === e.file)) tx.objectStore('files').delete(e.file); };
    }),
  };
}
type Store = ReturnType<typeof db>;

const full = (err: unknown) => err instanceof DOMException && (err.name === 'QuotaExceededError' || /quota/i.test(err.message));
/** Tries again with the oldest projects gone, while the browser says it is full */
async function roomy<T>(store: Store, keep: string | null, job: () => Promise<T>): Promise<T | undefined> {
  for (let i = 0; i < 50; i++) {
    try { return await job(); } catch (err) {
      if (!full(err)) return undefined;
      const old = (await store.list()).filter((e) => e.id !== keep).pop();
      if (!old) return undefined;
      await store.drop(old);
    }
  }
  return undefined;
}

/** The same file opened again is kept once: its name, size and type */
const fileKey = (f: Blob, name: string) => `${name}:${f.size}:${f.type}`;
const newId = () => (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

function smallPicture(src: Snapshot['thumb']): Promise<{ blob: Blob; w: number; h: number } | null> {
  const k = Math.min(1, THUMB / Math.max(src.width, src.height));
  const w = Math.max(1, Math.round(src.width * k)), h = Math.max(1, Math.round(src.height * k));
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
  c.getContext('2d')!.drawImage(src, 0, 0, w, h);
  return new Promise((resolve) => c.toBlob((b) => resolve(b ? { blob: b, w, h } : null), 'image/webp', 0.82));
}

/* ---------- Look ---------- */
const CSS = `
.kh-host { position: relative; z-index: 1; transition: margin 0.7s var(--ease-smooth), height 0.7s var(--ease-smooth), border-radius 0.7s var(--ease-smooth); }
/* kh-on: open, or still closing (the backdrop stays until the frame is full size again, so nothing jumps) */
html.kh-on, html.kh-on body { background: var(--dark-2); }
html.kh-on .kh-host { background: var(--dark-1); overflow: clip; }
html.kh-open .kh-host {
  margin: var(--frame-padding) var(--frame-padding) var(--frame-padding) var(--kh-w);
  height: calc(100svh - 2 * var(--frame-padding)); min-height: 0;
  border-radius: var(--radius-lg);
}
.kh-panel {
  --kh-pad: var(--gap-04);
  position: fixed; inset: 0 auto 0 0; z-index: 0;
  width: var(--kh-w);
  display: flex; flex-direction: column; gap: var(--gap-05);
  padding: var(--gap-05) var(--kh-pad) max(var(--gap-05), env(safe-area-inset-bottom));
  overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none;
  color: var(--ink-1);
  translate: -2rem 0; opacity: 0; visibility: hidden;
  transition: translate 0.7s var(--ease-smooth), opacity 0.4s var(--ease-smooth), visibility 0s 0.7s;
}
.kh-panel::-webkit-scrollbar { display: none; }
html.kh-open .kh-panel { translate: 0 0; opacity: 1; visibility: visible; transition: translate 0.7s var(--ease-smooth), opacity 0.6s var(--ease-smooth) 0.1s; }
.kh-title { padding-block: var(--gap-02) 0; font-family: var(--font-body); font-size: var(--text-md); line-height: var(--leading-md); letter-spacing: var(--tracking-md); }
.kh-date, .kh-note { font-family: var(--font-label); font-size: var(--label-sm); letter-spacing: var(--tracking-label-sm); line-height: 1.4; text-transform: uppercase; font-feature-settings: "case" 1; }
.kh-date, .kh-note, .kh-empty { color: var(--ink-2); }
.kh-empty { font-size: var(--text-sm); line-height: var(--leading-sm); }
.kh-list { display: flex; flex-direction: column; gap: var(--gap-05); }
.kh-item { position: relative; display: flex; flex-direction: column; align-items: flex-start; gap: var(--gap-02); width: 100%; text-align: left; color: inherit; }
.kh-pic { display: block; width: auto; height: auto; max-width: 100%; max-height: 12rem; border-radius: var(--radius-sm); background: var(--surface-3); outline: 2px solid transparent; outline-offset: 3px; transition: outline-color 0.3s var(--ease-smooth), opacity 0.3s var(--ease-smooth); }
.kh-item[aria-current="true"] .kh-pic { outline-color: var(--ink-1); }
@media (hover: hover) { .kh-item:hover .kh-pic { opacity: 0.8; } }
.kh-item:focus-visible { outline: none; }
.kh-item:focus-visible .kh-pic { outline-color: var(--focus-ring); }
.kh-note { margin-top: auto; padding-top: var(--gap-04); }
@media (max-width: 767px) {
  .kh-panel { --kh-pad: var(--gap-03); gap: var(--gap-04); }
  .kh-list { gap: var(--gap-04); }
  .kh-pic { max-height: 8rem; }
}
.pill.kh-pill[aria-expanded="true"] { background: var(--light-2); color: var(--dark-1); }
.kh-pill[hidden] { display: none; }
@media (prefers-reduced-motion: reduce) { .kh-host, .kh-panel, html.kh-open .kh-panel { transition: none; } }
`;
let styled = false;
function style() {
  if (styled) return;
  styled = true;
  const s = document.createElement('style');
  s.dataset.kit = 'history';
  s.textContent = CSS;
  document.head.prepend(s);
  document.documentElement.style.setProperty('--kh-w', 'clamp(7rem, 22vw, 12.5rem)');
}

const day = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' });
const hour = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
function when(at: number) {
  const d = new Date(at), now = new Date();
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  const label = same(d, now) ? 'Today' : same(d, yesterday) ? 'Yesterday' : day.format(d);
  return `${label}, ${hour.format(d)}`;
}

/** The ClockCounterClockwise icon (Phosphor, regular) for the History pill */
export const HISTORY_ICON = 'M136,80v43.47l36.12,21.67a8,8,0,0,1-8.24,13.72l-40-24A8,8,0,0,1,120,128V80a8,8,0,0,1,16,0Zm-8-48A95.44,95.44,0,0,0,60.08,60.15C52.81,67.51,46.35,74.59,40,82V64a8,8,0,0,0-16,0v40a8,8,0,0,0,8,8H72a8,8,0,0,0,0-16H49c7.15-8.42,14.27-16.35,22.39-24.57a80,80,0,1,1,1.66,114.75,8,8,0,1,0-11,11.64A96,96,0,1,0,128,32Z';

export function mountHistory(o: HistoryOptions) {
  style();
  const store = db(o.tool);
  const CURRENT = `108-history-${o.tool}-current`;
  let current: string | null = (() => { try { return localStorage.getItem(CURRENT); } catch { return null; } })();
  const setCurrent = (id: string | null) => { current = id; try { if (id) localStorage.setItem(CURRENT, id); else localStorage.removeItem(CURRENT); } catch { /* private mode */ } mark(); };
  let signedIn = !!account.now.signedIn;
  let isOpen = false;
  let timer = 0;
  let saving: Promise<void> = Promise.resolve();
  /** Files already kept, so a version does not store its file again */
  const kept = new WeakMap<Blob, string>();

  o.host.classList.add('kh-host');
  const panel = document.createElement('aside');
  panel.className = 'kh-panel inverted';
  panel.id = `kh-${o.tool}`;
  panel.setAttribute('aria-label', SAY.title);
  panel.inert = true;
  panel.innerHTML = `<div class="kh-title">${SAY.title}</div><div class="kh-list" role="list"></div><p class="kh-note">${SAY.note}</p>`;
  const list = panel.querySelector<HTMLElement>('.kh-list')!;
  document.body.prepend(panel);

  for (const b of o.buttons) {
    b.classList.add('kh-pill');
    b.setAttribute('aria-controls', panel.id);
    b.setAttribute('aria-expanded', 'false');
    b.addEventListener('click', () => { sound.tap(); toggle(); });
  }
  const showButtons = () => o.buttons.forEach((b) => { b.hidden = !signedIn; });
  showButtons();
  account.get().then((me) => { signedIn = !!me.signedIn; showButtons(); });
  account.onChange((me) => { signedIn = !!me.signedIn; showButtons(); if (!signedIn && isOpen) close(); });

  function mark() {
    list.querySelectorAll<HTMLElement>('.kh-item').forEach((el) => el.setAttribute('aria-current', String(el.dataset.id === current)));
  }
  /** Each project's element, kept between draws so a changed one can glide to the top */
  const shown = new Map<string, { el: HTMLButtonElement; at: number; url: string; entry: Entry }>();
  async function draw() {
    const entries = await store.list().catch(() => [] as Entry[]);
    const before = new Map([...shown].map(([id, v]) => [id, v.el.getBoundingClientRect().top]));
    for (const [id, v] of shown) if (!entries.some((e) => e.id === id)) { URL.revokeObjectURL(v.url); v.el.remove(); shown.delete(id); }
    const fresh = new Set<HTMLElement>();
    const els = entries.map((e) => {
      let v = shown.get(e.id);
      if (!v) {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'kh-item';
        el.dataset.id = e.id;
        el.setAttribute('role', 'listitem');
        el.innerHTML = '<img class="kh-pic" alt=""><span class="kh-date"></span>';
        el.addEventListener('click', () => { const now = shown.get(e.id); if (now) pick(now.entry); });
        v = { el, at: -1, url: '', entry: e };
        shown.set(e.id, v);
        if (before.size) fresh.add(el);
      }
      v.entry = e;
      if (v.at !== e.at) {
        if (v.url) URL.revokeObjectURL(v.url);
        v.url = URL.createObjectURL(e.thumb);
        v.at = e.at;
        const img = v.el.querySelector('img')!;
        img.width = e.w;
        img.height = e.h;
        img.src = v.url;
        v.el.querySelector('.kh-date')!.textContent = when(e.at);
        v.el.setAttribute('aria-label', `${e.name}, ${when(e.at)}`);
      }
      return v.el;
    });
    list.replaceChildren(...els);
    if (!entries.length) list.innerHTML = `<p class="kh-empty">${SAY.empty}</p>`;
    mark();
    if (!isOpen || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ease = getComputedStyle(document.documentElement).getPropertyValue('--ease-smooth').trim() || 'ease-out';
    // A shuffle: what changed rises to the top over the others, the ones it passed step down one after another
    let step = 0;
    for (const el of els) {
      if (fresh.has(el)) { el.animate([{ opacity: 0, transform: 'translateY(-0.75rem)' }, { opacity: 1, transform: 'none' }], { duration: 600, easing: ease }); continue; }
      const was = before.get(el.dataset.id!);
      const dy = was === undefined ? 0 : was - el.getBoundingClientRect().top;
      if (Math.abs(dy) < 1) continue;
      if (dy > 0) {
        el.animate([{ transform: `translateY(${dy}px)`, zIndex: 2 }, { transform: `translateY(${dy * 0.5}px) scale(1.04)`, zIndex: 2, offset: 0.5 }, { transform: 'none', zIndex: 2 }], { duration: 800, easing: ease });
      } else {
        el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 700, delay: 80 + step++ * 60, easing: ease, fill: 'backwards' });
      }
    }
  }

  let picking = false;
  async function pick(e: Entry) {
    if (e.id === current || picking) return;
    picking = true;
    try { await opening(e); } finally { picking = false; }
  }
  async function opening(e: Entry) {
    await save(); // what is open now stays as it is
    const f = await store.file(e.file).catch(() => undefined);
    if (!f) { await store.drop(e).catch(() => {}); draw(); return; }
    sound.tap();
    const file = f.blob instanceof File ? f.blob : new File([f.blob], f.name, { type: f.blob.type });
    kept.set(file, e.file);
    window.clearTimeout(timer);
    const was = current;
    setCurrent(e.id);
    frozen = false;
    let ok: boolean | void = false;
    try { ok = await o.onOpen(file, e.data, e); } catch (err) { console.error(err); }
    window.clearTimeout(timer); // opening it is not an edit
    if (ok === false) { setCurrent(was); return; } // it did not open: what was open stays the one in use
    const now = o.snapshot();
    last = now ? JSON.stringify(now.data) : JSON.stringify(e.data);
  }

  let moveDone = 0;
  function move() {
    o.onMove?.(true);
    window.clearTimeout(moveDone);
    const end = () => {
      o.host.removeEventListener('transitionend', onEnd);
      window.clearTimeout(moveDone);
      if (!isOpen) document.documentElement.classList.remove('kh-on');
      o.onMove?.(false);
    };
    const onEnd = (ev: TransitionEvent) => { if (ev.target === o.host && ev.propertyName.startsWith('margin')) end(); };
    o.host.addEventListener('transitionend', onEnd);
    moveDone = window.setTimeout(end, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 30 : 900);
  }
  function open() {
    if (isOpen || !signedIn) return;
    isOpen = true;
    draw();
    move();
    document.documentElement.classList.add('kh-on', 'kh-open');
    panel.inert = false;
    o.buttons.forEach((b) => b.setAttribute('aria-expanded', 'true'));
  }
  function close() {
    if (!isOpen) return;
    isOpen = false;
    move();
    document.documentElement.classList.remove('kh-open');
    panel.inert = true;
    o.buttons.forEach((b) => b.setAttribute('aria-expanded', 'false'));
  }
  const toggle = () => (isOpen ? close() : open());
  // Phones: the frame is too narrow to use while the column is open, so a tap on it closes the column (and does nothing else)
  const narrow = window.matchMedia('(max-width: 767px)');
  o.host.addEventListener('click', (e) => {
    if (!isOpen || !narrow.matches) return;
    e.preventDefault();
    e.stopPropagation();
    sound.tap();
    close();
  }, true);
  o.host.addEventListener('pointerdown', (e) => { if (isOpen && narrow.matches) e.stopPropagation(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen && !e.defaultPrevented && panel.contains(document.activeElement)) close(); });

  let frozen = false;
  /** What the open project was last saved (or opened) with: nothing changed, nothing is saved */
  let last = '';
  // After a reload the open project carries on: its saved settings count as unchanged
  if (current) store.list().then((all) => { const e = all.find((x) => x.id === current); if (e && !last) last = JSON.stringify(e.data); }).catch(() => {});
  async function write() {
    if (!signedIn) return;
    const s = o.snapshot();
    if (!s) return;
    const json = JSON.stringify(s.data);
    if (current && json === last) return;
    const pic = await smallPicture(s.thumb).catch(() => null);
    if (!pic) return;
    let key = kept.get(s.file);
    if (!key) {
      key = fileKey(s.file, s.name);
      const has = await store.hasFile(key).catch(() => false);
      if (!has) {
        // As much as the browser gives: ask it to keep our files, and make room by dropping the oldest projects
        navigator.storage?.persist?.().catch(() => {});
        const ok = await roomy(store, current, () => store.putFile(key!, s.file, s.name).then(() => true));
        if (!ok) return;
      }
      kept.set(s.file, key);
    }
    if (!current || frozen) setCurrent(newId());
    frozen = false;
    const entry: Entry = { id: current!, file: key, name: s.name, data: JSON.parse(JSON.stringify(s.data)), thumb: pic.blob, w: pic.w, h: pic.h, at: Date.now() };
    await roomy(store, entry.id, () => store.put(entry));
    last = json;
    if (isOpen) draw();
  }
  function save() {
    window.clearTimeout(timer);
    saving = saving.then(write).catch(() => {});
    return saving;
  }

  return {
    /** Something changed: saved a moment later */
    changed() { if (!signedIn) return; window.clearTimeout(timer); timer = window.setTimeout(save, LATER); },
    /** Saves right now (before the page goes away) */
    save,
    /** A new file was opened: the next save is a new project */
    fresh() { window.clearTimeout(timer); setCurrent(null); frozen = false; last = ''; },
    /** The project was exported: the next edit makes a new version, the exported one stays as it was */
    freeze() { save().then(() => { frozen = true; }); },
    /** Nothing is open any more (×) */
    clear() { window.clearTimeout(timer); setCurrent(null); last = ''; },
    open, close, toggle,
    get isOpen() { return isOpen; },
  };
}
export type History = ReturnType<typeof mountHistory>;
