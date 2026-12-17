/* =====================================================================
   PAGE UI: nav, reveals, copper design-flow trace, clock progress bar,
   photographic die-shot thumbnails. (The 3D hero lives in scene.js.)
   ===================================================================== */
import { drawDieThumb } from './textures.js?v=60';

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

/* ---------- survival-horror page mood ---------- */
{
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const hero = document.getElementById('hero');
  // flashlight follows the cursor once you're past the 3D story
  const torch = document.querySelector('.torch');
  if (torch && canHover) {
    addEventListener('pointermove', (e) => { torch.style.setProperty('--mx', e.clientX + 'px'); torch.style.setProperty('--my', e.clientY + 'px'); }, { passive: true });
    const tio = new IntersectionObserver(([en]) => torch.classList.toggle('on', !en.isIntersecting), { rootMargin: '0px 0px -60% 0px' });
    if (hero) tio.observe(hero);
  }
  // HUD status cycles through alerts
  const st = document.getElementById('hudStatus');
  const msgs = ['LAB ALERT', 'CONTAINMENT BREACH', 'POWER UNSTABLE', 'SECTOR 7 SEALED', 'LAB ALERT'];
  if (st && !reduce) { let k = 0; setInterval(() => { k = (k + 1) % msgs.length; st.textContent = msgs[k]; }, 3200); }
  if (!reduce) {
    // eyebrows type themselves in like a terminal log
    const tio2 = new IntersectionObserver((ents) => ents.forEach((en) => {
      if (!en.isIntersecting) return; tio2.unobserve(en.target);
      const el = en.target, full = el.textContent; let i = 0; el.textContent = ''; el.classList.add('typing');
      const tick = () => { el.textContent = full.slice(0, ++i); if (i < full.length) setTimeout(tick, 28 + Math.random() * 40); else setTimeout(() => el.classList.remove('typing'), 1400); };
      setTimeout(tick, 250);
    }), { threshold: 0.6 });
    document.querySelectorAll('.section > .eyebrow').forEach((el) => tio2.observe(el));
    // occasional power dip while reading the page below the story
    const bo = document.querySelector('.blackout');
    const dip = () => {
      if (bo && hero && hero.getBoundingClientRect().bottom < 0 && !document.hidden) {
        bo.classList.remove('dip'); void bo.offsetWidth; bo.classList.add('dip');
      }
      setTimeout(dip, 9000 + Math.random() * 12000);
    };
    setTimeout(dip, 8000);
  }
}
