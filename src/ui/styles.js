// WRECKOPOLIS UI stylesheet (owned by UI). Injected once into <head>.
// Look: THPS2/3 meets late-90s arcade racer — Bungee/Teko/Russo One, skewed panels, chunky ink shadows,
// halftone dots, vivid yellow/red/cyan/magenta. Bright: translucent colored panels, never black curtains over gameplay.
// Sizes are in rem; UI.js scales the root font-size with the window (16px @ 1080p).

const NOISE = "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 .55 0'/></filter><rect width='160' height='160' filter='url(%23n)'/></svg>\")";
const HALFTONE = 'radial-gradient(rgba(255,255,255,.16) 1px, transparent 1.6px) 0 0/7px 7px';
const HALFTONE_DARK = 'radial-gradient(rgba(21,18,31,.22) 1.1px, transparent 1.7px) 0 0/6px 6px';

export const CSS = `
@font-face { font-family: 'Bungee'; src: url('assets/fonts/Bungee-Regular.ttf') format('truetype'); font-display: block; }
@font-face { font-family: 'Teko'; src: url('assets/fonts/Teko.ttf') format('truetype'); font-weight: 300 700; font-display: block; }
@font-face { font-family: 'Russo One'; src: url('assets/fonts/RussoOne-Regular.ttf') format('truetype'); font-display: block; }

#ui-root { --pa: 40,26,110; --pb: 28,20,84; --y:#ffd21a; --r:#ff2d3c; --c:#19d3ff; --m:#ff2fa0; --g:#9cf21a; --o:#ff8a1a; --ink:#15121f; --navy:#1c1650;
  --ft:'Bungee','Arial Black',Impact,sans-serif; --fn:'Teko','Bahnschrift','Arial Narrow',sans-serif; --fb:'Russo One','Arial Black',sans-serif;
  font-family: var(--fb); color:#fff; -webkit-font-smoothing: antialiased; }
#ui-root * { box-sizing: border-box; }
.wk-msg, .wk-pos, .wk-tricks .total, .wk-tricks .pts { --tf: skewX(-10deg); }
.wk-lap { --tf: skewX(-12deg); }
.wk-dnf, .wk-stunt-prompt { --tf: translateX(-50%) skewX(-10deg); }
.wk-nitro .bar { --tf: skewX(-20deg); }
.wk-tagline { --tf: rotate(-3deg) skewX(-10deg); }
.wk-layer { position:absolute; inset:0; pointer-events:none; }
.wk-screen { position:absolute; inset:0; pointer-events:none; }
.wk-screen.out { animation: wkFadeOut .16s ease-in forwards; }
.wk-i { pointer-events:auto; }
.wk-hide { display:none !important; }
.wk-ft { font-family: var(--ft); } .wk-fn { font-family: var(--fn); }

/* ---------- keyframes ---------- */
@keyframes wkFadeOut { to { opacity:0; transform: translateX(-3rem) skewX(-6deg); } }
@keyframes wkSlideL { from { opacity:0; transform: translateX(-140%) skewX(-20deg); } 70% { opacity:1; transform: translateX(4%) skewX(-4deg);} to { opacity:1; transform:none; } }
@keyframes wkSlideR { from { opacity:0; transform: translateX(140%) skewX(20deg); } 70% { opacity:1; transform: translateX(-4%) skewX(4deg);} to { opacity:1; transform:none; } }
@keyframes wkDrop { from { opacity:0; transform: translateY(-60%) scale(1.3) rotate(-4deg); } 60% { opacity:1; transform: translateY(4%) scale(.97) rotate(1deg);} to { opacity:1; transform:none; } }
@keyframes wkPop { 0% { opacity:0; transform: var(--tf, translate(0)) scale(2.6) rotate(-8deg); } 35% { opacity:1; transform: var(--tf, translate(0)) scale(.9) rotate(2deg);} 55% { transform: var(--tf, translate(0)) scale(1.06) rotate(-1deg);} 100% { opacity:1; transform: var(--tf, translate(0)) scale(1) rotate(0);} }
@keyframes wkCount { 0% { opacity:.2; transform: scale(3.2) skewX(-10deg); } 14% { opacity:1; transform: scale(.92) skewX(-10deg);} 26% { transform: scale(1.05) skewX(-10deg);} 85% { opacity:1; transform: scale(1) skewX(-10deg);} 100% { opacity:.3; transform: scale(.7) skewX(-10deg) translateY(20%);} }
@keyframes wkWobble { 0%,100% { transform: skewX(-9deg) rotate(-2deg); } 50% { transform: skewX(-6deg) rotate(-1deg) scale(1.015); } }
@keyframes wkShine { 0% { background-position: -200% 0; } 60%,100% { background-position: 200% 0; } }
@keyframes wkBlink { 0%,49% { opacity:1; } 50%,100% { opacity:.25; } }
@keyframes wkPulse { 0%,100% { transform: var(--tf, translate(0)) scale(1); } 50% { transform: var(--tf, translate(0)) scale(1.06); } }
@keyframes wkTicker { from { transform: translateX(0); } to { transform: translateX(-50%); } }
@keyframes wkStripes { from { background-position: 0 0; } to { background-position: 5.6rem 0; } }
@keyframes wkSpin { to { transform: rotate(360deg); } }
@keyframes wkFloat { 0%,100% { transform: translateY(0) rotate(-3deg); } 50% { transform: translateY(-.4rem) rotate(-1deg); } }
@keyframes wkRowIn { from { opacity:0; transform: translateX(30%) skewX(-25deg); } to { opacity:1; transform: none; } }
@keyframes wkConfetti { from { transform: translateY(-10vh) rotate(0); } to { transform: translateY(110vh) rotate(720deg); } }
@keyframes wkShake { 0%,100% { transform: var(--tf, translate(0)) translate(0,0); } 25% { transform: var(--tf, translate(0)) translate(-.2rem,.1rem); } 50% { transform: var(--tf, translate(0)) translate(.2rem,-.15rem); } 75% { transform: var(--tf, translate(0)) translate(-.1rem,.2rem); } }
@keyframes wkGlow { 0%,100% { filter: drop-shadow(0 0 .2rem rgba(25,211,255,.7)); } 50% { filter: drop-shadow(0 0 .8rem rgba(25,211,255,1)); } }

/* ---------- generic pieces ---------- */
.wk-panel { position:relative; background: linear-gradient(135deg, rgba(var(--pa),.78), rgba(var(--pb),.72)); border: .18rem solid rgba(255,255,255,.9);
  box-shadow: .5rem .5rem 0 rgba(21,18,31,.75); --sk: -8deg; transform: skewX(var(--sk)); }
/* tall panels lean less: content inside is unskewed (upright), so a -8deg lean on a 40rem-tall card pushes the top-left /
   bottom-right corners of the text ~2.8rem past the slanted edge (glyphs hanging outside the panel) */
.wk-card .wk-panel, .wk-help .wk-panel { --sk: -3.5deg; }
.wk-panel::before { content:''; position:absolute; inset:0; background: ${HALFTONE}; pointer-events:none; opacity:.6; }
.wk-panel::after { content:''; position:absolute; inset:0; background: ${NOISE}; opacity:.14; mix-blend-mode: overlay; pointer-events:none; }
.wk-panel > .wk-unskew { transform: skewX(calc(var(--sk, -8deg) * -1)); position:relative; z-index:1; }
.wk-tag { display:inline-block; font-family: var(--ft); font-size: .95rem; letter-spacing:.06em; padding:.15rem .6rem; background: var(--m); color:#fff; transform: skewX(-12deg) rotate(-2deg);
  box-shadow: .22rem .22rem 0 var(--ink); }
.wk-h1 { font-family: var(--ft); font-size: 3.4rem; line-height:1; color: var(--y); transform: skewX(-10deg);
  text-shadow: .06em .06em 0 var(--r), .12em .12em 0 var(--ink); letter-spacing:.02em; }
.wk-h2 { font-family: var(--ft); font-size: 1.7rem; color:#fff; text-shadow: .08em .08em 0 var(--ink); transform: skewX(-8deg); }
.wk-hint { font-family: var(--fn); font-size: 1.45rem; letter-spacing:.06em; color:#fff; text-shadow: .1rem .1rem 0 var(--ink); opacity:.95; }
.wk-key { display:inline-block; font-family: var(--fb); font-size:.85rem; padding:.05rem .4rem; margin: 0 .2rem; border:.12rem solid #fff; border-radius:.25rem; background: rgba(21,18,31,.55); transform: translateY(-.1rem); }

/* ---------- menus ---------- */
.wk-menu { display:flex; flex-direction:column; gap:.42rem; }
.wk-row-wrap { animation: wkSlideL .26s cubic-bezier(.2,1.2,.35,1) both; animation-delay: calc(var(--i, 0) * 38ms); }
.wk-item { position:relative; display:flex; align-items:center; gap:1rem; font-family: var(--ft); font-size: 1.85rem; line-height:1.15; color:#fff; padding:.35rem 1.2rem .3rem 1rem;
  background: linear-gradient(90deg, rgba(var(--pa),.82), rgba(var(--pa),.5)); border-left: .45rem solid var(--c); transform: skewX(-12deg); cursor:pointer;
  text-shadow: .09em .09em 0 var(--ink); transition: transform .11s ease-out, background .11s, box-shadow .11s, color .11s; white-space:nowrap; }
.wk-item > * { transform: skewX(12deg); }
.wk-item .wk-lab { flex: 0 0 auto; }
.wk-item .wk-val { margin-left:auto; display:flex; align-items:center; gap:.6rem; font-size: 1.35rem; flex: 0 1 auto; min-width: 0; }
/* long select values (LAN host names, kick targets) get an ellipsis instead of running out of the row */
.wk-item .wk-vtxt { min-width: 0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; padding: 0 .12em .08em 0; }
.wk-item .wk-arrow { flex: 0 0 auto; }
.wk-item .wk-arrow { font-size:1.1rem; opacity:.65; padding: 0 .25rem; }
.wk-item .wk-sub { font-family: var(--fn); font-size:1.25rem; letter-spacing:.05em; opacity:.85; text-shadow:none; }
.wk-item.sel { background: var(--y); color: var(--ink); border-left-color: var(--r); text-shadow: none; transform: skewX(-12deg) translateX(.9rem);
  box-shadow: .35rem .35rem 0 var(--r), .7rem .7rem 0 rgba(21,18,31,.6); }
.wk-item.sel .wk-arrow { opacity:1; color: var(--r); }
.wk-item.sel::after { content:''; position:absolute; inset:0; background: linear-gradient(100deg, transparent 35%, rgba(255,255,255,.55) 48%, transparent 60%) 0 0/250% 100% no-repeat; animation: wkShine 2.4s ease-in-out infinite; pointer-events:none; }
@keyframes wkSelPop { 0% { transform: skewX(-12deg) translateX(0) scale(1); } 60% { transform: skewX(-12deg) translateX(1.1rem) scale(1.06); } 100% { transform: skewX(-12deg) translateX(.9rem) scale(1); } }
.wk-item.sel { animation: wkSelPop .16s ease-out; }
.wk-item.dis { opacity:.45; filter: grayscale(.6); }
.wk-item.big { font-size: 2.3rem; }
.wk-item.go.sel { background: var(--g); box-shadow: .35rem .35rem 0 var(--m), .7rem .7rem 0 rgba(21,18,31,.6); }
.wk-item.danger.sel { background: var(--r); color:#fff; box-shadow: .35rem .35rem 0 var(--y), .7rem .7rem 0 rgba(21,18,31,.6); }
.wk-item.small { font-size: 1.35rem; padding:.25rem .9rem; }
.wk-slider { width: 11rem; height: .9rem; background: rgba(21,18,31,.6); border:.12rem solid currentColor; position:relative; transform: skewX(-12deg) !important; }
.wk-slider > i { position:absolute; left:0; top:0; bottom:0; background: linear-gradient(90deg, var(--c), var(--m)); }
.wk-item.sel .wk-slider > i { background: linear-gradient(90deg, var(--r), var(--m)); }
.wk-check { display:inline-block; min-width: 3.4rem; text-align:center; padding: 0 .4rem; border:.12rem solid currentColor; font-size:1.1rem; }
.wk-check.on { background: var(--g); color: var(--ink); border-color: var(--ink); }
.wk-input { font-family: var(--ft); font-size: 1.3rem; width: 19rem; /* 16-char Bungee names ("WWWW…") fit without scrolling */ padding: .15rem .5rem; color: var(--ink); background:#fff; border: .15rem solid var(--ink); outline: none; transform: skewX(12deg); text-transform: uppercase; }
.wk-input:focus { background: #fffbe0; box-shadow: 0 0 0 .2rem var(--m); }

/* footer hint bar */
.wk-foot { position:absolute; left:0; right:0; bottom:1.4rem; display:flex; justify-content:center; gap:2rem; }
.wk-foot .wk-hint { background: rgba(var(--pb),.55); padding:.1rem 1rem; transform: skewX(-12deg); }

/* ---------- toasts ---------- */
.wk-toasts { position:absolute; right:1.6rem; top:16rem; display:flex; flex-direction:column; align-items:flex-end; gap:.5rem; }
/* menus: toasts sit bottom-center above the footer hints (the right side is where the setup/preview cards live,
   top-left is the title/logo) */
.wk-toasts.menu { right:auto; left:50%; top:auto; bottom: 4.4rem; transform: translateX(-50%); align-items:center; width: 34rem; }
.wk-toast { font-family: var(--fb); font-size: 1.15rem; line-height:1.2; padding: .45rem 1.4rem .45rem 1.1rem; color:#fff; background: linear-gradient(90deg, rgba(var(--pb),.9), rgba(60,30,130,.85));
  border-left: .45rem solid var(--c); transform: skewX(-12deg); box-shadow: .3rem .3rem 0 rgba(21,18,31,.7); animation: wkSlideR .24s cubic-bezier(.2,1.2,.35,1) both; max-width: 28rem; overflow-wrap: anywhere; }
.wk-toasts.menu .wk-toast { max-width: 34rem; text-align:center; }
.wk-toast > span { display:inline-block; transform: skewX(12deg); }
.wk-toast.warn { border-left-color: var(--y); } .wk-toast.error { border-left-color: var(--r); background: linear-gradient(90deg, rgba(150,10,30,.92), rgba(200,30,60,.85)); }
.wk-toast.good { border-left-color: var(--g); }
.wk-toast.out { animation: wkFadeOut .2s ease-in forwards; }
.wk-music { position:absolute; left:2rem; bottom:12rem; display:flex; align-items:stretch; transform: skewX(-12deg); animation: wkSlideL .3s cubic-bezier(.2,1.2,.35,1) both;
  box-shadow: .35rem .35rem 0 rgba(21,18,31,.7); }
.wk-music .n { font-family: var(--ft); font-size: 1.6rem; background: var(--m); color:#fff; padding: .15rem .7rem; display:flex; align-items:center; }
.wk-music .t { font-family: var(--fn); font-size: 1.9rem; letter-spacing:.04em; background: rgba(255,255,255,.95); color: var(--ink); padding: .1rem 1.1rem 0; line-height:1.3; max-width: 40rem; }
.wk-music .t > span { line-height:1.15; padding: .12rem 0 .04rem; }
.wk-music > * > span { display:inline-block; transform: skewX(12deg); }
.wk-music.out { animation: wkFadeOut .25s ease-in forwards; }
/* menus: the slide-in drops to the footer line (bottom 12rem sits on the main-menu description / left columns) */
.wk-layer.menu .wk-music { bottom: 1.2rem; }
.wk-layer.menu .wk-music .t { max-width: 32rem; }
.wk-layer.menu .wk-music .t > span { display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; padding-right:.1em; }

/* ---------- main menu ---------- */
@keyframes wkSlam { 0% { opacity:0; transform: scale(3.4) rotate(-6deg); filter: blur(6px); } 55% { opacity:1; transform: scale(.94) rotate(1deg); filter: blur(0); } 70% { transform: scale(1.04) rotate(-.5deg); } 100% { opacity:1; transform: none; } }
@keyframes wkFlash { 0% { opacity:0; } 8% { opacity:.85; } 100% { opacity:0; } }
.wk-screen.intro .wk-logo { animation: wkSlam .7s .15s cubic-bezier(.2,1.1,.3,1) both; }
.wk-screen.intro .wk-main-menu .wk-row-wrap { animation-delay: calc(var(--i, 0) * 60ms + 700ms); }
.wk-screen.intro .wk-tagline { animation-delay: 1.1s; }
.wk-screen.intro .wk-menu-desc span { animation-delay: 1.15s; }
.wk-flash { position:absolute; inset:0; background: #fff8d0; opacity:0; animation: wkFlash .6s .45s ease-out both; pointer-events:none; }
.wk-main-left { position:absolute; left:0; top:0; bottom:0; width: 44rem; background: linear-gradient(100deg, rgba(var(--pa),.5) 0%, rgba(var(--pa),.3) 70%, rgba(var(--pa),0) 100%);
  clip-path: polygon(0 0, 100% 0, 78% 100%, 0 100%); }
.wk-main-left::before { content:''; position:absolute; inset:0; background: ${HALFTONE}; opacity:.5; }
.wk-logo-wrap { position:absolute; left:3.2rem; top:3.2rem; transform-origin: 30% 60%; animation: wkWobble 4s ease-in-out infinite; }
.wk-logo { font-family: var(--ft); font-size: 6.4rem; line-height: .9; letter-spacing: -.01em; color: var(--y); position:relative;
  background: linear-gradient(180deg, #fff6b0 0%, #ffd21a 38%, #ff9a1a 62%, #ff5a1a 100%); -webkit-background-clip: text; background-clip:text; -webkit-text-fill-color: transparent;
  filter: drop-shadow(.06em .06em 0 #c4102a) drop-shadow(.05em .05em 0 var(--ink)) drop-shadow(.12em .14em 0 rgba(21,18,31,.55)); }
.wk-logo .shine { position:absolute; inset:0; background: linear-gradient(100deg, transparent 40%, rgba(255,255,255,.95) 50%, transparent 60%) 0 0/200% 100% no-repeat;
  -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent; animation: wkShine 3.6s ease-in-out infinite; }
.wk-logo-sub { display:flex; align-items:center; gap:.8rem; margin-top:.5rem; }
.wk-logo-sub .wk-tag { font-size: 1.05rem; }
.wk-logo-sub .ver { font-family: var(--fn); font-size: 1.3rem; color:#fff; opacity:.85; text-shadow: .1rem .1rem 0 var(--ink); }
.wk-tagline { position:absolute; left:3.6rem; top: 15.2rem; font-family: var(--fn); font-size: 1.9rem; color:#fff; background: var(--r); padding: .05rem 1rem 0; transform: rotate(-3deg) skewX(-10deg);
  box-shadow: .3rem .3rem 0 var(--ink); animation: wkPop .5s .35s cubic-bezier(.2,1.4,.4,1) both; letter-spacing:.03em; max-width: 36rem; }
.wk-main-menu { position:absolute; left:4rem; top: 21rem; width: 27rem; }
.wk-bottom-bar { position:absolute; left:0; right:0; bottom:0; height: 3rem; display:flex; align-items:stretch; background: rgba(21,18,60,.72); border-top:.2rem solid var(--y); overflow:hidden; }
.wk-bottom-bar .lab { flex: 0 0 auto; font-family: var(--ft); font-size: 1.15rem; display:flex; align-items:center; padding: 0 1.2rem; background: var(--y); color: var(--ink); clip-path: polygon(0 0,100% 0, calc(100% - 1rem) 100%, 0 100%); padding-right:2rem; }
.wk-bottom-bar .scroll { flex:1; overflow:hidden; position:relative; display:flex; align-items:center; }
.wk-bottom-bar .scroll > div { white-space:nowrap; font-family: var(--fn); font-size: 1.6rem; letter-spacing:.05em; animation: wkTicker 60s linear infinite; padding-top:.2rem; }
.wk-bottom-bar .scroll b { color: var(--y); font-weight:normal; margin: 0 1.4rem; }
.wk-np { position:absolute; left: 3.2rem; bottom: 4.2rem; display:flex; gap:.6rem; align-items:center; }
.wk-live { position:absolute; right:2rem; top:2rem; display:flex; align-items:stretch; transform: skewX(-12deg); box-shadow: .3rem .3rem 0 rgba(21,18,31,.6); }
.wk-live .dot { background: var(--r); color:#fff; font-family: var(--ft); font-size: 1.1rem; padding: .2rem .7rem; display:flex; align-items:center; gap:.4rem; }
.wk-live .dot i { width:.6rem; height:.6rem; border-radius:50%; background:#fff; animation: wkBlink 1s infinite; display:inline-block; }
.wk-live .lbl { background: rgba(255,255,255,.95); color: var(--ink); font-family: var(--ft); font-size: 1.1rem; padding: .2rem .8rem; }
.wk-live .lbl.flash { animation: wkPop .3s ease-out; }
.wk-live > * > * { transform: skewX(12deg); }

.wk-menu-desc { margin-top: 1.3rem; min-height: 2.2rem; }
.wk-menu-desc span { display:inline-block; font-family: var(--fn); font-size: 1.65rem; letter-spacing:.04em; color:#fff; background: rgba(21,18,60,.6); padding: .05rem .9rem 0; transform: skewX(-12deg); border-left: .3rem solid var(--y); }
.wk-menu-desc.in span { animation: wkSlideL .22s cubic-bezier(.2,1.2,.35,1) both; }
.wk-l3 { position:absolute; right: 3rem; bottom: 5.2rem; display:flex; align-items:stretch; transform: skewX(-12deg); box-shadow: .4rem .4rem 0 rgba(21,18,31,.6); }
.wk-l3.in { animation: wkSlideR .3s cubic-bezier(.2,1.2,.35,1) both; }
.wk-l3 .ps { font-family: var(--ft); font-size: 2.2rem; background: var(--y); color: var(--ink); padding: .1rem .9rem; display:flex; align-items:center; border-right: .5rem solid var(--cc, var(--r)); }
.wk-l3 .tx { background: rgba(255,255,255,.96); color: var(--ink); padding: .25rem 1.3rem .2rem; }
.wk-l3 .tx { max-width: 36rem; }
.wk-l3 .nm { font-family: var(--ft); font-size: 1.7rem; line-height: 1.1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; padding-right:.2em; }
.wk-l3 .cr { font-family: var(--fn); font-size: 1.4rem; letter-spacing: .08em; color: #5a4a8a; line-height:1.3; margin-bottom: -.2em; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.wk-l3 > * > *, .wk-l3 .ps { transform: skewX(12deg); }
.wk-l3 .ps { transform: none; }

/* ---------- generic two-column screen ---------- */
.wk-title-bar { position:absolute; left:3rem; top:2.4rem; display:flex; align-items:flex-end; gap: 1.2rem; animation: wkSlideL .25s cubic-bezier(.2,1.2,.35,1) both; }
.wk-col-left { position:absolute; left:3.2rem; top:9rem; width: 46rem; }
.wk-card { position:absolute; right:3.5rem; top:9rem; width: 34rem; animation: wkSlideR .28s cubic-bezier(.2,1.2,.35,1) both; }
.wk-card .big { font-family: var(--ft); font-size: 2.6rem; line-height:1; color: var(--y); text-shadow: .08em .08em 0 var(--ink); }
.wk-card .desc { font-family: var(--fn); font-size: 1.7rem; line-height:1.05; margin-top:.6rem; letter-spacing:.02em; }
.wk-card .meta { display:flex; gap:.6rem; margin-top: 1rem; flex-wrap:wrap; }
.wk-card .chip { font-family: var(--ft); font-size: .95rem; padding: .15rem .55rem; background: var(--c); color: var(--ink); transform: skewX(-10deg); }
.wk-card .icon { font-family: var(--ft); font-size: 7rem; line-height: 1; text-align:center; margin: .4rem 0 .2rem; color: #fff; text-shadow: .06em .06em 0 var(--m), .12em .12em 0 var(--ink); animation: wkFloat 3s ease-in-out infinite; }

@keyframes wkPanelPop { 0% { transform: skewX(var(--sk, -8deg)) scale(1.07) rotate(-1deg); } 100% { transform: skewX(var(--sk, -8deg)) scale(1); } }
.wk-card .wk-panel.locked { animation: wkPanelPop .35s ease-out; box-shadow: .5rem .5rem 0 var(--r), 1rem 1rem 0 rgba(21,18,31,.6); }

.wk-bgfill { position:absolute; inset:0; background: linear-gradient(180deg, #5ec8ff 0%, #9fe3ff 38%, #ffd27a 58%, #ff7a9c 78%, #7a3bd4 100%); overflow:hidden; }
.wk-bgfill .sun { position:absolute; left:50%; top: 22%; width: 34rem; height: 34rem; margin-left: -17rem; border-radius:50%;
  background: linear-gradient(180deg, #fff6b0, #ffb43a 55%, #ff4f8a); -webkit-mask: repeating-linear-gradient(180deg, #000 0 2.2rem, transparent 2.2rem 2.9rem); mask: repeating-linear-gradient(180deg, #000 0 2.2rem, transparent 2.2rem 2.9rem); opacity:.9; }
.wk-bgfill .grid { position:absolute; left:-50%; right:-50%; bottom:0; height: 42%; transform: perspective(30rem) rotateX(60deg); transform-origin: bottom;
  background: linear-gradient(transparent 0 96%, rgba(255,255,255,.7) 96%) 0 0/100% 3rem, linear-gradient(90deg, transparent 0 97%, rgba(255,255,255,.7) 97%) 0 0/4rem 100%, linear-gradient(180deg, #ff4fa3, #7a2bd4); }

/* ---------- garage ---------- */
.wk-garage-canvas { position:absolute; right: 0; top: 0; width: 62%; height: 100%; pointer-events:auto; }
.wk-garage-bg { position:absolute; inset:0; background: radial-gradient(ellipse at 68% 62%, #ffe27a 0%, #ffb43a 30%, #ff5a7a 62%, #6a2bd4 100%); }
.wk-garage-bg::after { content:''; position:absolute; inset:0; background: ${HALFTONE_DARK}; opacity:.55; }
.wk-garage-bg .sun { position:absolute; right:12%; top:10%; width: 26rem; height: 26rem; border-radius:50%;
  background: repeating-linear-gradient(180deg, rgba(255,255,255,.55) 0 1.4rem, transparent 1.4rem 2.2rem); opacity:.35; }
.wk-garage-bg .word { position:absolute; right: -2rem; bottom: 2rem; font-family: var(--ft); font-size: 12rem; color: rgba(255,255,255,.18); transform: skewX(-12deg); letter-spacing:-.02em; white-space:nowrap; }
.wk-stats { margin-top: 1rem; display:grid; grid-template-columns: 9rem 1fr; gap:.45rem 1rem; align-items:center; }
.wk-stats .k { font-family: var(--ft); font-size: 1.05rem; text-shadow: .08em .08em 0 var(--ink); }
.wk-bar { height: 1.1rem; display:flex; gap:.18rem; transform: skewX(-15deg); }
.wk-bar > i { flex:1; background: rgba(21,18,31,.45); border: .1rem solid rgba(255,255,255,.35); transition: background .2s; }
.wk-bar > i.on { background: linear-gradient(180deg, var(--y), var(--o)); border-color: var(--ink); }
.wk-bar > i.on.hi { background: linear-gradient(180deg, #ff6a6a, var(--r)); }
.wk-swatches { display:grid; grid-template-columns: repeat(8, 2.4rem); gap: .45rem; margin-top: .6rem; }
.wk-sw { width: 2.4rem; height: 2.4rem; transform: skewX(-12deg); border: .18rem solid rgba(255,255,255,.7); cursor:pointer; box-shadow: .18rem .18rem 0 var(--ink); transition: transform .1s; }
.wk-sw.sel { border-color: var(--y); transform: skewX(-12deg) scale(1.2); box-shadow: 0 0 0 .2rem var(--ink), .3rem .3rem 0 var(--r); }

/* ---------- lists (lobby, rooms, results) ---------- */
.wk-list { display:flex; flex-direction:column; gap:.3rem; }
.wk-prow { display:flex; align-items:center; gap:.8rem; padding: .3rem 1rem; font-family: var(--fb); font-size: 1.2rem; background: rgba(var(--pb),.72); transform: skewX(-10deg);
  border-left: .4rem solid var(--c); animation: wkRowIn .25s cubic-bezier(.2,1.2,.35,1) both; animation-delay: calc(var(--i,0) * 45ms); }
.wk-prow > * { transform: skewX(10deg); }
.wk-prow.local { background: linear-gradient(90deg, rgba(255,47,160,.85), rgba(120,30,160,.75)); border-left-color: var(--y); }
.wk-prow.cpu { opacity:.8; border-left-color: rgba(255,255,255,.4); }
.wk-prow.gone { opacity:.45; text-decoration: line-through; }
.wk-prow .chip { width: 1.3rem; height: 1.3rem; border: .12rem solid #fff; box-shadow: .12rem .12rem 0 var(--ink); flex: 0 0 auto; }
.wk-prow .nm { flex: 1 1 auto; overflow:hidden; text-overflow: ellipsis; white-space:nowrap; }
.wk-prow .sm { font-family: var(--fn); font-size: 1.35rem; opacity:.9; letter-spacing:.04em; white-space:nowrap; }
.wk-prow .rdy { font-family: var(--ft); font-size: .85rem; padding: .05rem .4rem; background: rgba(255,255,255,.2); }
.wk-prow .rdy.on { background: var(--g); color: var(--ink); }
.wk-prow .crown { color: var(--y); font-size: 1.2rem; text-shadow: .08rem .08rem 0 var(--ink); }
.wk-list.dense { gap:.16rem; }
.wk-list.dense .wk-prow { padding: .06rem 1rem; font-size: 1.02rem; gap:.6rem; }
.wk-list.dense .wk-prow .sm { font-size: 1.15rem; line-height:1.15; }
.wk-list.dense .wk-prow .sm[style*="min-width"] { min-width: 5.6rem !important; }
.wk-list.dense .wk-prow .chip { width: 1rem; height: 1rem; }
.wk-list.dense .wk-prow .rdy { font-size: .72rem; }
.wk-code { font-family: var(--ft); font-size: 4.2rem; letter-spacing: .12em; color: #fff; text-shadow: .06em .06em 0 var(--m), .12em .12em 0 var(--ink); line-height:1; }
.wk-chat { position:absolute; right: 3.5rem; bottom: 5.5rem; width: 34rem; height: 15rem; padding: .7rem 1rem; display:flex; flex-direction:column; }
.wk-chat .log { flex:1; overflow:hidden; display:flex; flex-direction:column; justify-content:flex-end; font-family: var(--fn); font-size: 1.45rem; line-height:1.1; letter-spacing:.02em; }
.wk-chat .log b { color: var(--y); font-weight: normal; }
.wk-chat .log .sys { color: var(--c); }
.wk-chat input { margin-top:.4rem; width:100%; transform:none; font-size: 1.1rem; text-transform:none; font-family: var(--fb); }

/* ---------- loading ---------- */
.wk-loading { position:absolute; inset:0; background: repeating-linear-gradient(-55deg, #ffd21a 0 2.8rem, #ffc000 2.8rem 5.6rem); animation: wkStripes 1.2s linear infinite; pointer-events:auto; }
.wk-loading::before { content:''; position:absolute; inset:0; background: ${HALFTONE_DARK}; opacity:.6; }
.wk-loading::after { content:''; position:absolute; inset:0; background: ${NOISE}; opacity:.25; mix-blend-mode: multiply; }
.wk-load-band { position:absolute; left:-5%; right:-5%; top: 30%; height: 40%; background: linear-gradient(90deg, var(--m), #8a2be2); transform: skewY(-5deg); box-shadow: 0 .8rem 0 var(--ink), 0 -.8rem 0 var(--ink); z-index:1; }
.wk-load-ghost { position:absolute; right:-2rem; top: 31%; z-index:1; font-family: var(--ft); font-size: 17rem; line-height:1; color: transparent; -webkit-text-stroke: .25rem rgba(255,255,255,.35); transform: skewY(-5deg) skewX(-10deg); white-space:nowrap; animation: wkSlideR .5s .1s both; }
.wk-load-in { position:absolute; left: 7%; right: 7%; top: 37%; z-index:2; }
.wk-load-in .kind { animation: wkSlideL .3s .05s both; }
.wk-load-in .name { font-family: var(--ft); font-size: 6.2rem; line-height:1; color:#fff; text-shadow: .06em .06em 0 var(--r), .12em .12em 0 var(--ink); transform: skewX(-10deg); margin-top:.8rem; animation: wkSlideL .35s .1s cubic-bezier(.2,1.2,.35,1) both; text-wrap: balance; overflow-wrap: anywhere; }
.wk-load-in .sub { font-family: var(--fn); font-size: 2.1rem; letter-spacing:.06em; margin-top:.4rem; color: var(--y); text-shadow: .1rem .1rem 0 var(--ink); animation: wkSlideL .35s .16s both; }
.wk-load-tip { position:absolute; left: 7%; right: 18%; bottom: 10%; z-index:2; font-family: var(--fn); font-size: 2.1rem; line-height:1.05; color: var(--ink); animation: wkSlideL .4s .25s both; }
.wk-load-tip b { font-family: var(--ft); font-weight:normal; font-size: 1.3rem; background: var(--ink); color: var(--y); padding: .1rem .5rem; margin-right: .7rem; display:inline-block; transform: skewX(-10deg) translateY(-.2rem); }
.wk-tire { position:absolute; right: 7%; bottom: 7%; z-index:2; width: 9rem; height: 9rem; border-radius:50%; background: repeating-conic-gradient(var(--ink) 0 10deg, #3a3550 10deg 20deg); border: .9rem solid var(--ink); animation: wkSpin .6s linear infinite; box-shadow: inset 0 0 0 1.6rem #3a3550, inset 0 0 0 2.2rem #c9c9d6; }
.wk-load-esc { position:absolute; right: 7%; top: calc(8% + 3.4rem); z-index:3; font-family: var(--fn); font-size: 1.7rem; color:#fff; background: var(--ink); padding: .1rem 1rem 0; transform: skewX(-12deg); animation: wkSlideR .25s both; }
.wk-load-top { position:absolute; left:7%; right:7%; top: 8%; z-index:2; font-family: var(--ft); font-size: 1.6rem; color: var(--ink); letter-spacing:.06em; }
.wk-load-pips { display:flex; gap:.5rem; margin-top:.7rem; }
.wk-load-pips i { width: 3.2rem; height: 1rem; transform: skewX(-20deg); background: rgba(21,18,31,.25); border: .14rem solid var(--ink); }
.wk-load-pips i.done { background: var(--ink); } .wk-load-pips i.cur { background: var(--m); animation: wkBlink .5s infinite; }
.wk-load-bar { position:absolute; left:7%; right:18%; bottom: 5.5%; height: 1.1rem; z-index:2; border: .18rem solid var(--ink); transform: skewX(-20deg); overflow:hidden; background: rgba(21,18,31,.15); }
.wk-load-bar i { position:absolute; left:0; top:0; bottom:0; width: 0; background: repeating-linear-gradient(-55deg, var(--ink) 0 .7rem, var(--m) .7rem 1.4rem); animation: wkLoadFill 2.2s cubic-bezier(.3,.6,.4,1) forwards; }
@keyframes wkLoadFill { from { width: 3%; } to { width: 92%; } }

/* ---------- how to play ---------- */
.wk-help { position:absolute; left:3.6rem; right:3.6rem; top:8.6rem; display:flex; gap:2.4rem; align-items:flex-start; animation: wkSlideL .28s cubic-bezier(.2,1.2,.35,1) both; }
.wk-help .wk-panel { padding: 1.1rem 1.6rem 1.3rem; background: linear-gradient(135deg, rgba(var(--pa),.94), rgba(var(--pb),.92)); }
.wk-help .c1 { flex: 1.25 1 0; }
.wk-help .c2 { flex: 1 1 0; }
.wk-help .r { display:grid; grid-template-columns: 1.25fr 1fr .8fr; gap:.8rem; align-items:center; padding:.32rem .2rem; border-bottom: .1rem solid rgba(255,255,255,.14); animation: wkRowIn .25s both; animation-delay: calc(var(--i,0) * 30ms + 120ms); }
.wk-help .r.hd { font-family: var(--ft); font-size: .95rem; color: var(--y); border-bottom: .14rem solid var(--y); text-shadow: .08em .08em 0 var(--ink); animation: none; }
.wk-help .r .a { font-family: var(--fb); font-size: 1.12rem; letter-spacing:.02em; }
.wk-help .r .k { font-family: var(--fn); font-size: 1.5rem; letter-spacing:.05em; color: #fff; }
.wk-help .r .k.p { color: var(--c); }
.wk-help .r.hd .a, .wk-help .r.hd .k { font-family: var(--ft); font-size: .95rem; color: var(--y); }
.wk-help .b { display:flex; gap:.8rem; align-items:flex-start; margin-top:.75rem; font-family: var(--fn); font-size: 1.45rem; line-height:1.08; letter-spacing:.02em; animation: wkRowIn .25s both; animation-delay: calc(var(--i,0) * 40ms + 120ms); }
.wk-help .b .wk-tag { flex: 0 0 6.2rem; text-align:center; font-size:.85rem; }
.wk-help-btn { position:absolute; left:3.2rem; bottom:4.6rem; width: 16rem; }
/* loading tip rotation */
.wk-load-tip .tx { display:inline; }
.wk-load-tip .tx.in { animation: wkTipIn .35s cubic-bezier(.2,1.2,.35,1) both; display:inline-block; }
@keyframes wkTipIn { from { opacity:0; transform: translateY(.8rem); } to { opacity:1; transform:none; } }
/* tournament results: table on the left, standings on the right */
.wk-res.side { left: 3.2rem; transform: none; width: 62rem; }
.wk-standings { top: 9rem; right: 3rem; width: 30rem; }
.wk-standings .wk-prow { font-size: 1.1rem; padding: .22rem .9rem; }
/* ---------- results / podium ---------- */
.wk-res { position:absolute; left: 50%; top: 9rem; width: 60rem; transform: translateX(-50%); }
.wk-res .hdr, .wk-res .row { display:grid; grid-template-columns: 4.2rem 1.6rem 1fr 9rem 6rem 6rem; align-items:center; gap: .8rem; }
.wk-res .hdr { font-family: var(--ft); font-size: .95rem; color: var(--y); padding: 0 1.2rem .3rem; text-shadow: .08em .08em 0 var(--ink); }
.wk-res .row { padding: .28rem 1.2rem; margin-bottom: .28rem; background: rgba(var(--pb),.78); transform: skewX(-10deg); border-left: .45rem solid var(--c);
  animation: wkRowIn .28s cubic-bezier(.2,1.2,.35,1) both; animation-delay: calc(var(--i,0) * 70ms + 150ms); font-size: 1.25rem; }
.wk-res .row > * { transform: skewX(10deg); }
.wk-res .row.local { background: linear-gradient(90deg, rgba(255,47,160,.9), rgba(140,30,180,.8)); border-left-color: var(--y); }
.wk-res .row.p1 { border-left-color: var(--y); } .wk-res .row.p2 { border-left-color: #d8e0ea; } .wk-res .row.p3 { border-left-color: #e08a3a; }
.wk-res .rk { font-family: var(--ft); font-size: 1.7rem; color: var(--y); text-shadow: .08em .08em 0 var(--ink); }
.wk-res .num { font-family: var(--fn); font-size: 1.75rem; text-align:right; letter-spacing:.03em; }
.wk-res .pts { font-family: var(--ft); font-size: 1.1rem; color: var(--g); text-align:right; text-shadow: .08em .08em 0 var(--ink); }
.wk-res .chip { width: 1.3rem; height: 1.3rem; border: .12rem solid #fff; }
/* name + car: the car name gives way first, then the driver name gets an ellipsis */
.wk-res .nm { display:flex; align-items:baseline; min-width:0; white-space:nowrap; overflow:hidden; }
.wk-res .nm b { font-weight:normal; flex: 0 1 auto; min-width: 0; overflow:hidden; text-overflow:ellipsis; }
.wk-res.dense .row { padding: .08rem 1.2rem; margin-bottom: .14rem; }
.wk-res.dense .rk { font-size: 1.3rem; } .wk-res.dense .num { font-size: 1.4rem; } .wk-res.dense .nm { font-size: .95rem; }
.wk-res.dense .chip { width: 1.05rem; height: 1.05rem; }
.wk-res .nm small { font-family: var(--fn); font-size: 1.2rem; opacity:.75; margin-left:.5rem; letter-spacing:.04em; flex: 0 100 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; }
.wk-podium { position:absolute; left:50%; bottom: 13rem; transform: translateX(-50%); display:flex; align-items:flex-end; gap: 1.2rem; }
.wk-pod { width: 15rem; display:flex; flex-direction:column; align-items:center; animation: wkDrop .5s cubic-bezier(.2,1.3,.4,1) both; }
/* podium names wrap onto 2 lines ("MAXIMILIANA / CRASHWELL") before an ellipsis kicks in */
.wk-pod .nm { font-family: var(--ft); font-size: 1.4rem; line-height:1.1; text-shadow: .08em .08em 0 var(--ink); text-align:center; margin-bottom:.4rem; max-width: 15rem; padding: 0 .2rem .1rem;
  display:-webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow:hidden; overflow-wrap: anywhere; }
.wk-pod .pt { font-family: var(--fn); font-size: 1.8rem; color: var(--y); text-shadow: .08em .08em 0 var(--ink); }
.wk-pod .blk { width:100%; display:flex; align-items:flex-start; justify-content:center; font-family: var(--ft); font-size: 5rem; color: var(--ink); transform: skewX(-6deg);
  box-shadow: .5rem .5rem 0 rgba(21,18,31,.6); position:relative; overflow:hidden; }
.wk-pod .blk::after { content:''; position:absolute; inset:0; background: ${HALFTONE_DARK}; }
.wk-pod.p1 .blk { height: 16rem; background: linear-gradient(180deg, #fff3a0, var(--y)); }
.wk-pod.p2 .blk { height: 11rem; background: linear-gradient(180deg, #ffffff, #b8c4d4); }
.wk-pod.p3 .blk { height: 8rem; background: linear-gradient(180deg, #ffc890, #e0782a); }
.wk-pod .chip { width: 3.2rem; height: 1.2rem; margin-bottom: .4rem; transform: skewX(-12deg); border:.12rem solid #fff; box-shadow: .15rem .15rem 0 var(--ink); }
.wk-confetti { position:absolute; inset:0; overflow:hidden; pointer-events:none; }
.wk-confetti i { position:absolute; top:-5vh; width:.7rem; height:1.1rem; animation: wkConfetti linear infinite; }

/* ---------- pause / overlay ---------- */
.wk-dim { position:absolute; inset:0; background: linear-gradient(110deg, rgba(255,47,160,.16), rgba(25,211,255,.12)); backdrop-filter: saturate(1.25) blur(1.5px); pointer-events:auto; }
.wk-pause { position:absolute; left: 50%; top: 50%; width: 30rem; margin-left:-15rem; margin-top:-14rem; animation: wkDrop .25s cubic-bezier(.2,1.3,.4,1) both; }
.wk-pause .wk-tag { text-wrap: balance; line-height: 1.35; max-width: 100%; }

/* ---------- HUD ---------- */
.wk-hud { position:absolute; inset:0; pointer-events:none; }
.wk-hud.dim > *:not(.wk-msgs):not(.wk-hurt) { opacity:.55; }
.wk-leftcol { position:absolute; left:2rem; top:1.6rem; display:flex; flex-direction:column; align-items:flex-start; gap:.7rem; }
.wk-hud.board .wk-msgs, .wk-hud.board .wk-tricks { opacity:0; }
.wk-pos { position:relative; display:flex; align-items:flex-end; transform: skewX(-10deg); padding-bottom:.35rem; }
.wk-pos .p { font-family: var(--ft); font-size: 5.6rem; line-height:.82; color: var(--y); text-shadow: .05em .05em 0 var(--r), .1em .1em 0 var(--ink); }
.wk-pos .s { font-family: var(--ft); font-size: 2rem; color: var(--y); text-shadow: .06em .06em 0 var(--r), .12em .12em 0 var(--ink); margin-left:.1rem; align-self:flex-start; margin-top:.35rem; }
.wk-pos .t { font-family: var(--fn); font-size: 2.7rem; line-height:.8; color:#fff; text-shadow: .08em .08em 0 var(--ink); margin-left:.4rem; }
.wk-pos.bump { animation: wkPop .35s ease-out; }
.wk-lapbox { position:relative; margin-left:.2rem; display:flex; flex-direction:column; gap:.25rem; align-items:flex-start; }
.wk-lap { font-family: var(--ft); font-size: 1.5rem; background: var(--c); color: var(--ink); padding: .05rem .8rem; transform: skewX(-12deg); box-shadow: .25rem .25rem 0 var(--ink); }
.wk-lap > span { display:inline-block; transform: skewX(12deg); }
.wk-lap.final { background: var(--r); color:#fff; animation: wkPulse .6s ease-in-out infinite; }
.wk-times { font-family: var(--fn); font-size: 1.7rem; line-height: 1; letter-spacing:.04em; text-shadow: .09rem .09rem 0 var(--ink); margin-top:.2rem; }
.wk-times .k { color: var(--y); margin-right:.5rem; font-size: 1.3rem; }
.wk-times .best { color: var(--g); }
.wk-times .score { color: var(--y); font-size: 2rem; display:inline-block; transform-origin: left center; }
.wk-times .score.bump { animation: wkPop .3s ease-out; }
.wk-times .score .k { color: #fff; }
.wk-stand { position:relative; margin-top:.2rem; display:flex; flex-direction:column; gap:.16rem; width: 19rem; }
.wk-srow { display:flex; align-items:center; gap:.45rem; height: 1.75rem; padding: 0 .6rem 0 .4rem; background: rgba(var(--pb),.6); transform: skewX(-12deg); font-size: 1rem; transition: background .2s; }
.wk-srow > * { transform: skewX(12deg); }
.wk-srow .ps { font-family: var(--ft); width: 1.7rem; text-align:right; color: var(--y); font-size: .95rem; }
.wk-srow .ch { width: .5rem; height: 1.2rem; flex: 0 0 auto; }
.wk-srow .nm { flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; text-shadow: .06rem .06rem 0 var(--ink); }
.wk-srow .gp { font-family: var(--fn); font-size: 1.3rem; color: #e0e6ff; letter-spacing:.03em; }
.wk-srow.me { background: rgba(255,47,160,.88); }
.wk-srow.watch { background: rgba(255,210,26,.92); color: var(--ink); } .wk-srow.watch .nm { text-shadow:none; } .wk-srow.watch .ps, .wk-srow.watch .gp { color: var(--ink); }
.wk-srow.me .ps { color:#fff; }
.wk-srow.dead { opacity:.5; } .wk-srow.dead .nm { text-decoration: line-through; }
.wk-srow.fin .gp { color: var(--g); }
.wk-srow.gap { height:.6rem; background: none; justify-content:center; }

.wk-speedo { position:absolute; right: 1.2rem; bottom: .8rem; width: 19rem; height: 19rem; }
.wk-speedo canvas { width:100%; height:100%; }
.wk-nitro { position:absolute; right: 21rem; bottom: 2.2rem; width: 15rem; }
.wk-nitro .lb { font-family: var(--ft); font-size: 1.05rem; color: #19d3ff; text-shadow: .08em .08em 0 var(--ink); margin-bottom:.2rem; display:flex; justify-content:space-between; }
.wk-nitro .bar { height: 1.5rem; display:flex; gap:.18rem; transform: skewX(-20deg); padding:.18rem; background: rgba(21,18,31,.55); border: .14rem solid #fff; }
.wk-nitro .bar > i { flex:1; background: rgba(255,255,255,.1); }
.wk-nitro .bar > i.on { background: linear-gradient(180deg, #b8f6ff, #19d3ff 60%, #0a8ac0); box-shadow: 0 0 .5rem rgba(25,211,255,.8); }
.wk-nitro.full .lb, .wk-nitro.full .bar { animation: wkBlink .5s infinite; }
.wk-nitro.active .bar { animation: wkShake .12s infinite; border-color: #19d3ff; }
.wk-nitro.active .bar > i.on { background: linear-gradient(180deg, #fff, #ffe066 50%, var(--o)); box-shadow: 0 0 .7rem rgba(255,170,30,.9); }
.wk-dmg { position:absolute; left: 1.6rem; bottom: 1.4rem; display:flex; align-items:flex-end; gap: .7rem; }
.wk-dmg svg { width: 4.6rem; height: 8.2rem; filter: drop-shadow(.2rem .2rem 0 rgba(21,18,31,.8)); }
.wk-dmg .hp { display:flex; flex-direction:column; gap:.25rem; }
.wk-dmg .hp .lb { font-family: var(--ft); font-size: 1rem; text-shadow: .08em .08em 0 var(--ink); }
.wk-dmg .hp .bar { width: 12rem; height: 1.2rem; transform: skewX(-20deg); background: rgba(21,18,31,.55); border: .14rem solid #fff; padding:.14rem; }
.wk-dmg .hp .bar > i { display:block; height:100%; background: var(--g); transition: width .15s, background .3s; }
.wk-dmg.crit .hp .bar { animation: wkBlink .4s infinite; }
.wk-mini { position:absolute; right: 1.6rem; top: 1.6rem; width: 13rem; height: 13rem; border-radius:50%; overflow:hidden; border: .25rem solid #fff;
  box-shadow: .3rem .3rem 0 rgba(21,18,31,.7), inset 0 0 0 .2rem var(--ink); background: radial-gradient(circle, rgba(40,30,110,.55), rgba(20,16,60,.7)); }
.wk-mini canvas { width:100%; height:100%; }
.wk-fps { position:absolute; z-index: 50; right: .6rem; top: .3rem; font-family: var(--fn); font-size: 1.2rem; color: var(--g); text-shadow: .08rem .08rem 0 var(--ink); }
.wk-msgs { position:absolute; left:0; right:0; top: 22%; display:flex; flex-direction:column; align-items:center; gap:.6rem; }
.wk-msg { font-family: var(--ft); font-size: 4.2rem; line-height: 1.05; color: var(--y); text-shadow: .05em .05em 0 var(--r), .1em .1em 0 var(--ink); transform: skewX(-10deg); animation: wkPop .4s cubic-bezier(.2,1.4,.4,1) both; text-align:center;
  max-width: 60rem; padding: 0 .3em; text-wrap: balance; }
.wk-msg .sub { display:block; font-family: var(--fn); font-size: 2rem; color:#fff; text-shadow: .08em .08em 0 var(--ink); letter-spacing:.06em; margin-top: .3rem; }
.wk-msg.small { font-size: 2.4rem; color:#fff; text-shadow: .07em .07em 0 var(--m), .13em .13em 0 var(--ink); }
.wk-msg.warn { color: var(--r); text-shadow: .05em .05em 0 #fff, .1em .1em 0 var(--ink); animation: wkPop .4s both, wkPulse .5s .4s ease-in-out infinite; }
.wk-msg.good { color: var(--g); text-shadow: .05em .05em 0 var(--ink), .1em .1em 0 rgba(21,18,31,.5); }
.wk-msg.out { animation: wkFadeOut .25s ease-in forwards; }
.wk-count { position:absolute; left:0; right:0; top: 30%; text-align:center; font-family: var(--ft); font-size: 13rem; line-height:1; color: var(--y);
  text-shadow: .04em .04em 0 var(--r), .08em .08em 0 var(--ink), 0 0 2rem rgba(255,210,26,.5); }
.wk-count.go { color: var(--g); font-size: 9rem; text-shadow: .04em .04em 0 var(--m), .08em .08em 0 var(--ink); }
.wk-count > span { display:inline-block; animation: wkCount 1s ease-out both; }
.wk-count.go > span { animation: wkCount 1.4s ease-out both; }
@keyframes wkHurt { 0% { opacity: var(--k, .6); } 100% { opacity: 0; } }
.wk-hurt { position:absolute; inset:0; opacity:0; background: radial-gradient(ellipse at center, transparent 55%, rgba(255,30,50,.55) 85%, rgba(255,20,40,.85) 100%); }
.wk-hurt.on { animation: wkHurt .45s ease-out forwards; }
@keyframes wkBurst { 0% { opacity:0; transform: translate(-50%,-50%) scale(.2) rotate(0); } 25% { opacity:.9; } 100% { opacity:0; transform: translate(-50%,-50%) scale(1.6) rotate(40deg); } }
.wk-count .burst { position:absolute; left:50%; top:50%; width: 34rem; height: 34rem; z-index:-1; border-radius:50%;
  background: repeating-conic-gradient(rgba(255,210,26,.55) 0 8deg, transparent 8deg 22deg); -webkit-mask: radial-gradient(circle, transparent 18%, #000 30%, transparent 70%); mask: radial-gradient(circle, transparent 18%, #000 30%, transparent 70%);
  animation: wkBurst 1s ease-out both; }
.wk-count.ready { font-size: 4.5rem; color: #fff; text-shadow: .05em .05em 0 var(--m), .1em .1em 0 var(--ink); top: 34%; }
.wk-count.ready > span { animation: wkSlideL .3s cubic-bezier(.2,1.2,.35,1) both; }
.wk-count.go .burst { background: repeating-conic-gradient(rgba(156,242,26,.6) 0 8deg, transparent 8deg 22deg); animation-duration: 1.3s; }
.wk-count { isolation: isolate; }
.wk-wrong { position:absolute; left:0; right:0; top: 40%; text-align:center; }
.wk-dnf { position:absolute; left:50%; top: 13%; transform: translateX(-50%) skewX(-10deg); font-family: var(--ft); font-size: 1.8rem; background: var(--r); padding: .1rem 1.2rem; box-shadow: .3rem .3rem 0 var(--ink); animation: wkPulse .8s infinite; }
.wk-tricks { position:absolute; left:0; right:0; bottom: 21%; display:flex; flex-direction:column; align-items:center; gap:.1rem; }
.wk-tricks .names { font-family: var(--ft); font-size: 1.55rem; color:#fff; text-shadow: .08em .08em 0 var(--ink); max-width: 60rem; text-align:center; line-height:1.15; }
.wk-tricks .names span { display:inline-block; animation: wkSlideR .2s cubic-bezier(.2,1.3,.4,1) both; }
.wk-tricks .names span.new { color: var(--y); }
.wk-tricks .names { overflow:hidden; max-height: 3.7rem; padding: 0 1rem; }
.wk-tricks .names em { font-style:normal; color: var(--c); font-size:.85em; }
.wk-tricks .names .more { opacity:.7; }
.wk-tricks .pts { font-family: var(--ft); font-size: 2.6rem; color: var(--y); text-shadow: .05em .05em 0 var(--r), .1em .1em 0 var(--ink); transform: skewX(-10deg); }
.wk-tricks .pts em { font-style:normal; color: var(--c); margin-left:.5rem; }
.wk-tricks .total { font-family: var(--ft); font-size: 3.4rem; color: var(--g); text-shadow: .05em .05em 0 var(--m), .1em .1em 0 var(--ink); animation: wkPop .45s cubic-bezier(.2,1.4,.4,1) both; transform: skewX(-10deg); }
.wk-tricks.fade { transition: opacity .5s; opacity:0; }
.wk-tricks .tl { width: 16rem; height: .45rem; background: rgba(21,18,31,.5); transform: skewX(-20deg); margin-top:.2rem; }
.wk-tricks .tl i { display:block; height:100%; width:100%; background: linear-gradient(90deg, var(--y), var(--r)); }
.wk-tricks .bail { color: var(--r); text-shadow: .05em .05em 0 #fff, .1em .1em 0 var(--ink); }
.wk-lap.bump, .wk-times .best.bump { animation: wkPop .35s ease-out; }
.wk-stunt-prompt { position:absolute; left:50%; bottom: 16%; transform: translateX(-50%) skewX(-10deg); font-family: var(--ft); font-size: 2rem; color: #fff; background: rgba(var(--pa),.8); padding: .2rem 1.4rem; box-shadow: .3rem .3rem 0 var(--ink); white-space:nowrap; }
.wk-stunt-prompt.hot { background: var(--r); font-size: 2.8rem; animation: wkPulse .5s ease-in-out infinite; }
.wk-spec { position:absolute; left:50%; bottom: 2.2rem; transform: translateX(-50%); display:flex; align-items:stretch; box-shadow: .35rem .35rem 0 rgba(21,18,31,.7); }
.wk-spec > div { transform: skewX(-12deg); display:flex; align-items:center; padding: .2rem 1rem; }
.wk-spec > div > * { transform: skewX(12deg); }
.wk-spec .a { background: var(--r); font-family: var(--ft); font-size: 1rem; }
.wk-spec .n { background: rgba(255,255,255,.95); color: var(--ink); font-family: var(--ft); font-size: 1.6rem; gap:.6rem; }
.wk-spec .n .chip { width: .7rem; height: 1.5rem; display:inline-block; }
.wk-spec { position:absolute; }
.wk-spec > .wk-spec-note { position:absolute; left:50%; bottom: 100%; margin-bottom:.5rem; transform: translateX(-50%) skewX(-12deg); white-space:nowrap; background: var(--ink); color: var(--y); font-family: var(--ft); font-size: .95rem; padding: .15rem .8rem; }
.wk-spec > .wk-spec-note.wk-hide { display:none; }
.wk-spec .k { background: var(--y); color: var(--ink); font-family: var(--ft); font-size: 1.2rem; cursor:pointer; pointer-events:auto; }
.wk-tv { position:relative; display:flex; align-items:stretch; transform: skewX(-12deg); box-shadow: .3rem .3rem 0 rgba(21,18,31,.6); }
.wk-tv .dot { background: var(--r); color:#fff; font-family: var(--ft); font-size: 1rem; padding: .15rem .6rem; display:flex; align-items:center; gap:.4rem; }
.wk-tv .dot i { width:.55rem; height:.55rem; border-radius:50%; background:#fff; animation: wkBlink 1s infinite; display:inline-block; }
.wk-tv .lbl { background: rgba(255,255,255,.95); color: var(--ink); font-family: var(--ft); font-size: 1rem; padding: .15rem .7rem; }
.wk-tv > * > * { transform: skewX(12deg); }
.wk-derby { position:absolute; left:50%; top: 1.4rem; transform: translateX(-50%); display:flex; gap:.5rem; }
.wk-derby > div { transform: skewX(-12deg); padding: .15rem 1.1rem; background: rgba(var(--pb),.75); border-bottom: .3rem solid var(--r); text-align:center; box-shadow: .3rem .3rem 0 rgba(21,18,31,.6); }
.wk-derby > div > * { transform: skewX(12deg); display:block; }
.wk-derby .k { font-family: var(--ft); font-size: .85rem; color: var(--y); }
.wk-derby .v { font-family: var(--fn); font-size: 2.6rem; line-height: .95; }
.wk-derby .v.low { color: var(--r); animation: wkBlink .5s infinite; }
.wk-stunt { position:absolute; left: 2rem; top: 1.6rem; width: 21rem; }
.wk-stunt .ttl { font-family: var(--ft); font-size: 2.1rem; line-height:1; color: var(--y); text-shadow: .06em .06em 0 var(--r), .12em .12em 0 var(--ink); transform: skewX(-10deg); }
.wk-stunt .att { display:flex; gap:.4rem; margin-top:.6rem; align-items:center; }
.wk-stunt .att i { width: 2rem; height: 1rem; transform: skewX(-20deg); background: rgba(255,255,255,.25); border: .12rem solid #fff; }
.wk-stunt .att i.used { background: var(--r); } .wk-stunt .att i.cur { background: var(--y); animation: wkBlink .6s infinite; }
.wk-stunt .att span { font-family: var(--ft); font-size: 1rem; margin-left:.4rem; text-shadow: .08em .08em 0 var(--ink); }
.wk-stunt .ph { margin-top:.5rem; display:inline-block; font-family: var(--ft); font-size: 1.1rem; background: var(--c); color: var(--ink); padding: .05rem .7rem; transform: skewX(-12deg); }
.wk-stunt .sc { font-family: var(--fn); font-size: 1.7rem; margin-top:.4rem; text-shadow: .09rem .09rem 0 var(--ink); line-height:1.05; }
.wk-stunt .sc b { color: var(--y); font-weight:normal; }
.wk-stunt .lb { margin-top: .7rem; display:flex; flex-direction:column; gap:.15rem; }
.wk-aim { position:absolute; left: 58%; top: 26%; width: 15rem; height: 18rem; filter: drop-shadow(.25rem .25rem 0 rgba(21,18,31,.6)); }
.wk-aim svg { width:100%; height:100%; overflow:visible; }
.wk-stunt-pop { position:absolute; left:0; right:0; top: 26%; text-align:center; font-family: var(--ft); font-size: 5rem; color: var(--y); text-shadow: .05em .05em 0 var(--r), .1em .1em 0 var(--ink); animation: wkPop .45s both; }
.wk-stunt-pop small { display:block; font-size: 1.6rem; color:#fff; }

.wk-board.wk-panel { background: linear-gradient(135deg, rgba(var(--pa),.94), rgba(var(--pb),.92)); }
.wk-board { position:absolute; left:50%; top: 50%; --sk: -3.5deg; transform: translate(-50%,-50%) skewX(var(--sk)); width: 52rem; padding: 1.2rem 2.6rem 1.4rem; }
/* minmax(0,1fr): a 24-char name must not widen its own row's grid (that shoved GAP/PING/PTS out of their columns) */
.wk-board .row { display:grid; grid-template-columns: 3rem 1.2rem minmax(0,1fr) 7rem 6rem 5rem; gap:.7rem; align-items:center; padding: .18rem .8rem; font-size: 1.1rem; }
.wk-board .row .nm { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.wk-board .row:nth-child(odd) { background: rgba(255,255,255,.07); }
.wk-board .row.me { background: rgba(255,47,160,.8); }
.wk-board .row .rk { font-family: var(--ft); color: var(--y); }
.wk-board .row .num { font-family: var(--fn); font-size: 1.5rem; text-align:right; }
.wk-board .row .chip { width: 1rem; height: 1rem; border: .1rem solid #fff; }
.wk-board .hdr { font-family: var(--ft); font-size: .85rem; color: var(--y); background:none !important; }
`;

let injected = false;
export function injectStyles() {
  if (injected) return;
  injected = true;
  const st = document.createElement('style');
  st.id = 'wk-ui-styles';
  st.textContent = CSS;
  document.head.appendChild(st);
}
