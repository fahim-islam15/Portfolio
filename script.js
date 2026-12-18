/* =====================================================================
   PAGE UI: nav, reveals, copper design-flow trace, clock progress bar,
   photographic die-shot thumbnails. (The 3D hero lives in scene.js.)
   ===================================================================== */
import { drawDieThumb } from './textures.js?v=75';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const nav = document.getElementById('nav');
const waveFill = document.getElementById('waveFill');
const traceFill = document.getElementById('traceFill');
const flow = document.getElementById('flowTrack');
const steps = [...document.querySelectorAll('.step')];
const links = [...document.querySelectorAll('.links a')];
const sections = links.map((a) => document.querySelector(a.getAttribute('href'))).filter(Boolean);

const year = document.getElementById('year');
if (year) year.textContent = new Date().getFullYear();

const io = new IntersectionObserver((entries) => {
  entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
}, { threshold: 0.15, rootMargin: '0px 0px -40px 0px' });
document.querySelectorAll('.reveal').forEach((el) => io.observe(el));

function onScroll() {
  const y = window.scrollY, vh = window.innerHeight;
  const max = document.documentElement.scrollHeight - vh;
  if (waveFill) waveFill.style.width = (max > 0 ? (y / max) * 100 : 0) + '%';
  if (nav) nav.classList.toggle('scrolled', y > 40);
  if (flow && traceFill) {
    const r = flow.getBoundingClientRect(), line = vh * 0.6;
    traceFill.style.height = clamp((line - r.top) / r.height, 0, 1) * 100 + '%';
    steps.forEach((s) => s.classList.toggle('lit', s.getBoundingClientRect().top + 16 < line));
  }
  let current = null;
  sections.forEach((sec, i) => { if (sec.getBoundingClientRect().top < vh * 0.4) current = links[i]; });
  links.forEach((a) => a.classList.toggle('active', a === current));
}
addEventListener('scroll', onScroll, { passive: true });

/* ---- inertial smooth scrolling (mouse wheel + anchor links) ---- */
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const maxScroll = () => document.documentElement.scrollHeight - innerHeight;
let target = scrollY, current = scrollY, raf = 0, driving = false;
function step() {
  current += (target - current) * 0.085;
  if (Math.abs(target - current) < 0.4) current = target;
  driving = true; window.scrollTo(0, current); driving = false;
  raf = current === target ? 0 : requestAnimationFrame(step);
}
function scrollToY(y) { target = clamp(y, 0, maxScroll()); current = scrollY; if (!raf) raf = requestAnimationFrame(step); }
if (!reduce) {
  addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.defaultPrevented) return;
    e.preventDefault();
    const d = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * innerHeight : e.deltaY;
    if (!raf) current = scrollY;
    target = clamp(target + d, 0, maxScroll());
    if (!raf) raf = requestAnimationFrame(step);
  }, { passive: false });
  // keyboard / scrollbar / touch scrolling: stay in sync
  addEventListener('scroll', () => { if (!driving && !raf) target = current = scrollY; }, { passive: true });
}
document.querySelectorAll('a[href^="#"]').forEach((a) => a.addEventListener('click', (e) => {
  const id = a.getAttribute('href');
  const el = id === '#top' ? document.body : document.querySelector(id);
  if (!el) return;
  e.preventDefault();
  const y = id === '#top' ? 0 : el.getBoundingClientRect().top + scrollY - 70;
  if (reduce) window.scrollTo(0, y); else scrollToY(y);
}));
addEventListener('resize', onScroll);
onScroll();

// die-shot thumbnails (texture generation is shared with the 3D scene)
const thumbs = [...document.querySelectorAll('.thumb')];
const draw = () => thumbs.forEach((cv) => drawDieThumb(cv, +cv.dataset.seed || 1, {
  zoom: cv.dataset.zoom ? +cv.dataset.zoom : undefined,
  bright: cv.classList.contains('die-bg') ? 0.8 : 1.25,
  streak: cv.classList.contains('die-bg') ? 0.25 : 0.55,
}));
setTimeout(draw, 60);
// redraw only when the width really changes (phones fire resize whenever the URL bar slides)
let to, lastW = innerWidth;
addEventListener('resize', () => { if (innerWidth === lastW) return; lastW = innerWidth; clearTimeout(to); to = setTimeout(draw, 200); });

// subtle 3D tilt on cards (mouse / trackpad only; touch screens skip it)
const canHover = matchMedia('(hover: hover) and (pointer: fine)').matches;
function addTilt(el) {
  el.addEventListener('pointermove', (e) => {
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
    el.style.setProperty('--rx', (-y * 6).toFixed(2) + 'deg');
    el.style.setProperty('--ry', (x * 8).toFixed(2) + 'deg');
    el.style.setProperty('--mx', ((x + 0.5) * 100).toFixed(1) + '%');
    el.style.setProperty('--my', ((y + 0.5) * 100).toFixed(1) + '%');
  });
  el.addEventListener('pointerleave', () => { el.style.setProperty('--rx', '0deg'); el.style.setProperty('--ry', '0deg'); });
}
if (canHover) document.querySelectorAll('.proj, .cell').forEach(addTilt);

// "Explore in 3D": open the real GDS layout in the Tiny Tapeout 3D viewer (loads only on click)
const gdsModal = document.getElementById('gdsModal'), gdsFrame = document.getElementById('gdsFrame'), gdsTitle = document.getElementById('gdsTitle');
document.querySelectorAll('.view3d').forEach((b) => b.addEventListener('click', () => {
  if (!gdsModal) return;
  gdsFrame.src = 'https://gds-viewer.tinytapeout.com/?model=' + b.dataset.gds;
  gdsTitle.textContent = 'GDS · ' + (b.closest('.proj').querySelector('h3')?.textContent || '3D layout');
  gdsModal.hidden = false;
}));
const closeGds = () => { if (gdsModal) { gdsModal.hidden = true; gdsFrame.src = 'about:blank'; } };
document.getElementById('gdsClose')?.addEventListener('click', closeGds);
gdsModal?.addEventListener('click', (e) => { if (e.target === gdsModal) closeGds(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') closeGds(); });

// Tiny Tapeout feature: poster tilt + blueprint wipe transition into the chip page
const ttFeature = document.getElementById('ttFeature');
if (ttFeature) {
  const poster = ttFeature.querySelector('.tt-poster');
  if (canHover) ttFeature.addEventListener('pointermove', (e) => {
    const r = poster.getBoundingClientRect();
    poster.style.setProperty('--rx', (-((e.clientY - r.top) / r.height - 0.5) * 12).toFixed(2) + 'deg');
    poster.style.setProperty('--ry', (((e.clientX - r.left) / r.width - 0.5) * 16).toFixed(2) + 'deg');
  });
  ttFeature.addEventListener('pointerleave', () => { poster.style.removeProperty('--rx'); poster.style.removeProperty('--ry'); });
  ttFeature.addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    e.preventDefault();
    const w = document.createElement('div'); w.className = 'tt-wipe';
    w.style.setProperty('--cx', e.clientX + 'px'); w.style.setProperty('--cy', e.clientY + 'px');
    document.body.appendChild(w);
    requestAnimationFrame(() => requestAnimationFrame(() => w.classList.add('go')));
    setTimeout(() => { location.href = ttFeature.href; }, 720);
  });
  addEventListener('pageshow', () => document.querySelectorAll('.tt-wipe').forEach((w) => w.remove()));
}

/* ---------- projects synced with GitHub ----------
   Every public, non-fork repo of the account becomes a project card in the Projects grid on its own:
   push a new repo and it is on the site at the next visit. Hand-written cards (data-repo) keep their
   text. All cards are sorted newest first by the repo's creation date and renumbered TO-001, TO-002…
   To keep a repo off the site, give it the GitHub topic "hide-from-portfolio". Responses are cached
   for 30 min per visitor so the public API limit (60 requests/hour) is never hit. */
{
  const USER = 'fahim-islam15';
  const SKIP = new Set(['portfolio', USER.toLowerCase()]);
  const HIDE_TOPIC = 'hide-from-portfolio';
  const LANG = { Verilog: '#b2b7f8', SystemVerilog: '#dae1c2', VHDL: '#adb2cb', Python: '#3572a5', 'C++': '#f34b7d', C: '#8b8b8b',
    MATLAB: '#e16737', JavaScript: '#f1e05a', TypeScript: '#3178c6', HTML: '#e34c26', Tcl: '#e4cc98', 'Jupyter Notebook': '#da5b0b', Shell: '#89e051' };
  const grid = document.querySelector('#projects .projects');
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pretty = (n) => n.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  const seedOf = (n) => { let h = 7; for (const ch of n) h = (h * 31 + ch.charCodeAt(0)) % 997; return h + 3; };
  const isNew = (r) => (Date.now() - new Date(r.created_at)) / 864e5 < 30;
  const card = (r) => {
    const tags = (r.topics && r.topics.length ? r.topics : [r.language].filter(Boolean)).slice(0, 4).map((t) => `<li>${esc(t)}</li>`).join('');
    const lang = r.language ? `<span class="gh-lang" style="--c:${LANG[r.language] || '#a5b4fc'}"><i></i>${esc(r.language.toUpperCase())}</span>` : '';
    const el = document.createElement('article');
    el.className = 'proj reveal'; el.dataset.repo = r.name;
    el.innerHTML = `<span class="bolt" style="top:10px;left:10px"></span><span class="bolt" style="top:10px;right:10px"></span>
      <div class="thumb-wrap"><canvas class="thumb" data-seed="${seedOf(r.name)}"></canvas></div>
      <div class="proj-body">
        <span class="proj-id">TO-000 · GITHUB ${lang ? '· ' + lang : ''}</span>
        <h3>${esc(pretty(r.name))}</h3>
        <p>${esc(r.description || 'New project, details coming soon.')}</p>
        ${tags ? `<ul class="chips">${tags}</ul>` : ''}
        <div class="proj-links"><a class="proj-link" href="${esc(r.html_url)}" target="_blank" rel="noopener">View repo →</a></div>
      </div>`;
    return el;
  };
  const apply = (repos) => {
    if (!grid) return;
    const byName = new Map(repos.map((r) => [r.name.toLowerCase(), r]));
    const have = new Set([...grid.querySelectorAll('[data-repo]')].map((el) => el.dataset.repo.toLowerCase()));
    repos
      .filter((r) => !r.fork && !r.private && !SKIP.has(r.name.toLowerCase()) && !have.has(r.name.toLowerCase()) && !(r.topics || []).includes(HIDE_TOPIC))
      .forEach((r) => {
        const el = card(r); grid.appendChild(el);
        if (canHover) addTilt(el);
        const cv = el.querySelector('.thumb'); thumbs.push(cv);
        requestAnimationFrame(() => drawDieThumb(cv, +cv.dataset.seed, { bright: 1.25, streak: 0.55 }));
        io.observe(el);
      });
    // newest project first (by when its repo was created), then renumber
    const date = (el) => { const r = byName.get((el.dataset.repo || '').toLowerCase()); return r ? new Date(r.created_at).getTime() : 0; };
    const cards = [...grid.children].sort((a, b) => date(b) - date(a));
    cards.forEach((el, i) => {
      grid.appendChild(el);
      const id = el.querySelector('.proj-id');
      if (id) id.innerHTML = id.innerHTML.replace(/^TO-\d+/, 'TO-' + String(i + 1).padStart(3, '0'));
      const r = byName.get((el.dataset.repo || '').toLowerCase());
      const h = el.querySelector('h3');
      if (r && isNew(r) && h && !h.querySelector('.gh-new')) h.insertAdjacentHTML('beforeend', '<span class="gh-new">NEW</span>');
    });
  };
  const KEY = 'gh-repos-v2', TTL = 30 * 60 * 1000;
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { /* ignore */ }
  if (cached && Date.now() - cached.t < TTL) apply(cached.repos);
  else {
    // the site's own cached endpoint (Vercel) first; straight from GitHub when that isn't there (local preview)
    const get = (url, opts) => fetch(url, opts).then((res) => (res.ok ? res.json() : Promise.reject(res.status)));
    get('/api/repos')
      .then((d) => (Array.isArray(d) ? d : Promise.reject('bad')))
      .catch(() => get(`https://api.github.com/users/${USER}/repos?per_page=100&sort=created`, { headers: { Accept: 'application/vnd.github+json' } }))
      .then((repos) => {
        const slim = repos.map(({ name, description, html_url, language, topics, fork, private: priv, pushed_at, created_at }) =>
          ({ name, description, html_url, language, topics, fork, private: priv, pushed_at, created_at }));
        try { localStorage.setItem(KEY, JSON.stringify({ t: Date.now(), repos: slim })); } catch (e) { /* ignore */ }
        apply(slim);
      })
      .catch(() => { if (cached) apply(cached.repos); });   // offline or rate-limited: last copy, else the hand-written cards as they are
  }
}
