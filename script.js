/* =====================================================================
   PAGE UI: nav, reveals, copper design-flow trace, clock progress bar,
   photographic die-shot thumbnails. (The 3D hero lives in scene.js.)
   ===================================================================== */
import { drawDieThumb } from './textures.js?v=72';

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
if (canHover) document.querySelectorAll('.proj, .cell').forEach((el) => {
  el.addEventListener('pointermove', (e) => {
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
    el.style.setProperty('--rx', (-y * 6).toFixed(2) + 'deg');
    el.style.setProperty('--ry', (x * 8).toFixed(2) + 'deg');
    el.style.setProperty('--mx', ((x + 0.5) * 100).toFixed(1) + '%');
    el.style.setProperty('--my', ((y + 0.5) * 100).toFixed(1) + '%');
  });
  el.addEventListener('pointerleave', () => { el.style.setProperty('--rx', '0deg'); el.style.setProperty('--ry', '0deg'); });
});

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

/* ---------- live GitHub repos ----------
   Every public, non-fork repo of the account shows up here on its own: push a new repo to GitHub and
   it is on the site at the next visit. Repos already featured above are skipped. To keep a repo off
   the site, give it the GitHub topic "hide-from-portfolio". Responses are cached for 30 min per
   visitor so the public API rate limit (60 requests/hour) is never an issue. */
{
  const USER = 'fahim-islam15';
  const SKIP = new Set(['vga_controller', '3x3-multipler', 'golomb_rice-style', 'tinycpu', 'portfolio', USER.toLowerCase()]);
  const HIDE_TOPIC = 'hide-from-portfolio';
  const PAGE = 6;
  const LANG = { Verilog: '#b2b7f8', SystemVerilog: '#dae1c2', VHDL: '#adb2cb', Python: '#3572a5', 'C++': '#f34b7d', C: '#8b8b8b',
    MATLAB: '#e16737', JavaScript: '#f1e05a', TypeScript: '#3178c6', HTML: '#e34c26', Tcl: '#e4cc98', 'Jupyter Notebook': '#da5b0b', Shell: '#89e051' };
  const box = document.getElementById('ghLive'), grid = document.getElementById('ghRepos');
  const meta = document.getElementById('ghMeta'), more = document.getElementById('ghMore');
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pretty = (n) => n.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  const ago = (iso) => {
    const d = (Date.now() - new Date(iso)) / 864e5;
    if (d < 1) return 'today'; if (d < 2) return 'yesterday'; if (d < 30) return Math.floor(d) + ' days ago';
    if (d < 365) return Math.floor(d / 30) + ' mo ago'; return Math.floor(d / 365) + ' yr ago';
  };
  const card = (r) => {
    const fresh = (Date.now() - new Date(r.created_at)) / 864e5 < 30;
    const topics = (r.topics || []).slice(0, 4).map((t) => `<li>${esc(t)}</li>`).join('');
    const lang = r.language ? `<span class="gh-lang" style="--c:${LANG[r.language] || '#a5b4fc'}"><i></i>${esc(r.language)}</span>` : '';
    return `<article class="mini gh-card">
      <span class="proj-id">GITHUB · UPDATED ${esc(ago(r.pushed_at).toUpperCase())}</span>
      <h4>${esc(pretty(r.name))}${fresh ? '<span class="gh-new">NEW</span>' : ''}</h4>
      <p>${esc(r.description || 'No description yet.')}</p>
      ${topics ? `<ul class="chips">${topics}</ul>` : ''}
      <div class="gh-foot">${lang}${r.stargazers_count ? `<span>★ ${r.stargazers_count}</span>` : ''}
        <a href="${esc(r.html_url)}" target="_blank" rel="noopener">View repo →</a></div>
    </article>`;
  };
  const render = (repos) => {
    const list = repos
      .filter((r) => !r.fork && !r.private && !SKIP.has(r.name.toLowerCase()) && !(r.topics || []).includes(HIDE_TOPIC))
      .sort((a, b) => new Date(b.pushed_at) - new Date(a.pushed_at));
    if (!list.length) return;
    let shown = 0;
    const step = () => {
      grid.insertAdjacentHTML('beforeend', list.slice(shown, shown + PAGE).map(card).join(''));
      shown = Math.min(list.length, shown + PAGE);
      more.hidden = shown >= list.length;
    };
    step();
    more.addEventListener('click', step);
    meta.textContent = `${list.length} repos · synced live`;
    box.hidden = false;
  };
  const KEY = 'gh-repos-v1', TTL = 30 * 60 * 1000;
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { /* ignore */ }
  if (cached && Date.now() - cached.t < TTL) render(cached.repos);
  else if (box) {
    fetch(`https://api.github.com/users/${USER}/repos?per_page=100&sort=pushed`, { headers: { Accept: 'application/vnd.github+json' } })
      .then((res) => (res.ok ? res.json() : Promise.reject(res.status)))
      .then((repos) => {
        const slim = repos.map(({ name, description, html_url, language, stargazers_count, topics, fork, private: priv, pushed_at, created_at }) =>
          ({ name, description, html_url, language, stargazers_count, topics, fork, private: priv, pushed_at, created_at }));
        try { localStorage.setItem(KEY, JSON.stringify({ t: Date.now(), repos: slim })); } catch (e) { /* ignore */ }
        render(slim);
      })
      .catch(() => { if (cached) render(cached.repos); });   // offline or rate-limited: fall back to the last copy, else stay hidden
  }
}
