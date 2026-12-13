# Fahim Islam — VLSI Portfolio

A scroll-driven 3D portfolio. Scroll down and the camera flies from an e-beam inspection tool over a 300 mm wafer to a die, then a CPU block and a gray SEM scan that finds a defect. It ends on FinFETs and a copper interconnect stack lifting out of the chip.

**Live site:** https://fahim-islam15.github.io/portfolio/

## Scroll stages

| # | Stage | What you see |
|---|---|---|
| 01 | E-beam inspection | Chrome e-beam column over an iridescent wafer; the beam switches on |
| 02 | Multibeam | Many beams inspect dies in parallel; one defect flagged red |
| 03 | Die | 20 × 20 mm die shot: CPU, GPU, L2 SRAM, SerDes, DDR PHY, bond pads |
| 04 | Block | CPU core with SRAM macros and a copper power mesh |
| 05 | SEM scan | Gray nanoscale pattern; the beam finds a bridge defect and boxes it in red |
| 06 | Transistor | 3D chip surface; FinFET + Cu M1–M5 stack lifts out of its pit |

## How it's built

- **three.js** (WebGL) with a custom wafer shader: thin-film interference, diffraction-grating rainbow and softbox reflections
- Procedural silicon textures (cell tile → CPU block → die) generated at load, so every zoom level matches
- A continuous spline camera path, inertial smooth scrolling and depth fog
- No build step: plain HTML, CSS and ES modules

| File | Purpose |
|---|---|
| `index.html` | Page content |
| `style.css` | Styling |
| `scene.js` | 3D scene, camera path, inspection stages |
| `textures.js` | Procedural die / block / cell textures |
| `script.js` | Page UI: nav, reveals, smooth scroll |

## Run locally

```bash
python -m http.server 8000
```

Then open http://localhost:8000. A local server is needed because ES modules don't load from `file://`.

## Projects featured

- [Golomb-Rice Encoder](https://github.com/fahim-islam15/Golomb_Rice-style): RTL → GDSII on sky130
- [VGA Controller 800×600](https://github.com/fahim-islam15/VGA_Controller): RTL → GDSII on sky130
- [3×3 Multiplier](https://github.com/fahim-islam15/3x3-Multipler): FPGA + ASIC flows
- [tinycpu](https://github.com/fahim-islam15/tinycpu): 8-bit CPU visualized on a round LCD

## Connect

[GitHub](https://github.com/fahim-islam15) · [LinkedIn](https://www.linkedin.com/in/fahim-islam-7530b2200/)
