// Touch / phone stylesheet (FIX-TOUCH, owned by UI). Injected once by UI next to styles.js. Every rule except the
// .wk-safe wrapper and the hidden-by-default pieces is scoped under an <html> state class set by touch.js:
//   wk-touch (touch UI on) · wk-compact (phone-size landscape) · wk-touchdev (phone/tablet) · wk-kbd · wk-portrait
// so the desktop exe renders exactly as before. Control sizes are CSS px x --tcs (OPTIONS > CONTROLS SIZE): a thumb is
// the same size on every screen; the HUD keeps its rem scale.
export const TOUCH_CSS = `
html { --sat: env(safe-area-inset-top, 0px); --sar: env(safe-area-inset-right, 0px); --sab: env(safe-area-inset-bottom, 0px); --sal: env(safe-area-inset-left, 0px); --tcs: 1; --vvh: 100vh; --vvt: 0px; }
.wk-safe { position:absolute; inset:0; pointer-events:none; }
.wk-tc, .wk-tback, .wk-rotate { display:none; }

/* ---------- touch UI: gestures, safe areas ---------- */
html.wk-touch, html.wk-touch body, html.wk-touchdev, html.wk-touchdev body { touch-action:none; overscroll-behavior:none; -webkit-user-select:none; user-select:none;
  -webkit-touch-callout:none; -webkit-tap-highlight-color: transparent; -webkit-text-size-adjust: 100%; }
html.wk-touch input, html.wk-touchdev input { -webkit-user-select:text; user-select:text; -webkit-touch-callout:default; touch-action:manipulation; }
html.wk-touch .wk-i, html.wk-touch .wk-item { touch-action:manipulation; }
html.wk-touch .wk-safe, html.wk-touchdev .wk-safe { top: var(--sat); right: var(--sar); bottom: var(--sab); left: var(--sal); }
html.wk-rootinset .wk-safe { inset: 0 !important; } /* the page already insets #ui-root itself (web index.html): no second inset */
/* full-bleed backgrounds reach back under the notch / rounded corners / home bar */
html.wk-touch .wk-safe :is(.wk-loading, .wk-garage-bg, .wk-dim, .wk-hurt, .wk-confetti, .wk-flash),
html.wk-touchdev .wk-safe :is(.wk-loading, .wk-garage-bg, .wk-dim, .wk-hurt, .wk-confetti, .wk-flash) { inset: calc(-1 * var(--sat)) calc(-1 * var(--sar)) calc(-1 * var(--sab)) calc(-1 * var(--sal)); }
html.wk-touch .wk-bottom-bar, html.wk-touchdev .wk-bottom-bar { left: calc(-1 * var(--sal)); right: calc(-1 * var(--sar)); bottom: calc(-1 * var(--sab)); height: calc(3rem + var(--sab)); padding: 0 var(--sar) var(--sab) var(--sal); }
html.wk-touch .wk-main-left, html.wk-touchdev .wk-main-left { left: calc(-1 * var(--sal)); top: calc(-1 * var(--sat)); bottom: calc(-1 * var(--sab)); width: calc(44rem + var(--sal)); }
html.wk-touch .wk-garage-canvas { touch-action:none; }
/* keyboard hints make no sense on glass (the clickable ones - results / podium - stay) */
html.wk-touch .wk-foot .wk-hint:not(.wk-i) { display:none; }
html.wk-touch .wk-menu-desc { display:none; }
html.wk-touch .wk-fps { right:auto; left:50%; transform: translateX(-50%); top:.1rem; }

/* ---------- BACK button (Esc) on menu screens ---------- */
html.wk-touch .wk-tback.on { display:flex; position:absolute; z-index:30; left:6px; top:6px; height: 40px; min-width: 88px; padding: 0 14px 0 10px; align-items:center; justify-content:center; gap:6px;
  font-family: var(--ft); font-size: 15px; color:#fff; background: var(--r); border: 3px solid #fff; transform: skewX(-12deg); box-shadow: 4px 4px 0 var(--ink); pointer-events:auto; touch-action:manipulation; cursor:pointer; }
html.wk-touch .wk-tback > span { display:inline-block; transform: skewX(12deg); }
html.wk-touch .wk-tback.press { background: var(--y); color: var(--ink); transform: skewX(-12deg) scale(.94); }
html.wk-touch.wk-tb .wk-title-bar { left: calc(3rem + 92px); }

/* ---------- menus: tap targets ---------- */
html.wk-touch .wk-item { min-height: 40px; } /* + the gap below (::before) = a 44 px tap pitch */
html.wk-touch .wk-item::before { content:''; position:absolute; left:0; right:0; top:-.26rem; bottom:-.26rem; } /* the gaps between rows still hit a row */
html.wk-touch .wk-item .wk-arrow { padding: .15rem .8rem; font-size: 1.3rem; opacity:.9; }
html.wk-touch .wk-item.t-select .wk-val { flex: 1 1 auto; min-width: 52%; justify-content: space-between; } /* ▶ at the row end, ◀ half >= a quarter row */
html.wk-touch .wk-item.t-select .wk-vtxt { flex: 1 1 auto; text-align:center; }
html.wk-touch .wk-item.t-slider .wk-slider { height: 1.5rem; touch-action:none; }
html.wk-touch .wk-item.t-slider.sel { transform: skewX(-12deg); animation:none; } /* the bar must not jump away from the dragging thumb */
html.wk-touch .wk-item.t-toggle .wk-check { min-width: 4.6rem; padding: .1rem .6rem; }
html.wk-touch .wk-sw { width: 3rem; height: 3rem; }
html.wk-touch .wk-swatches { grid-template-columns: repeat(8, 3rem); gap: .6rem; }
html.wk-touch .wk-spec .k { min-width: 70px; min-height: 40px; justify-content:center; font-size: 1.7rem; }
/* results / podium: the whole screen is the CONTINUE button */
.wk-tapcatch { display:none; }
html.wk-touch .wk-tapcatch { display:block; position:absolute; inset:0; pointer-events:auto; touch-action:manipulation; }
html.wk-touch .wk-foot .wk-hint.wk-i { padding: .5rem 1.6rem; font-size: 1.7rem; background: var(--y); color: var(--ink); text-shadow:none; }
html.wk-touch .wk-foot .wk-hint.wk-i .wk-key { display:none; }
html.wk-touch .wk-foot .wk-hint.wk-i.alt { background: rgba(var(--pb),.85); color:#fff; }
/* lobby chat: SEND button for the phone keyboard */
.wk-chat .send { display:none; }
html.wk-touch .wk-chat .row { display:flex; gap:.5rem; align-items:stretch; margin-top:.4rem; }
html.wk-touch .wk-chat .row input { margin-top:0; flex:1 1 auto; min-width:0; font-size: max(16px, 1.1rem); } /* >=16px: iOS doesn't zoom into the field */
html.wk-touch .wk-chat .send { display:flex; align-items:center; padding: 0 .9rem; font-family: var(--ft); font-size: 1.1rem; background: var(--g); color: var(--ink); border: .15rem solid var(--ink); cursor:pointer; pointer-events:auto; touch-action:manipulation; }

/* ---------- compact (phone landscape, ~932x430): denser layout, scrolling menu columns ---------- */
html.wk-compact .wk-title-bar { top: .9rem; }
html.wk-compact .wk-title-bar .wk-h1 { font-size: 2.7rem; }
html.wk-compact .wk-col-left { top: 6.6rem !important; max-height: calc(100% - 7.2rem); overflow-y:auto; overflow-x:hidden; padding: .35rem 2.4rem 1.4rem .7rem; margin-left: -.7rem;
  scrollbar-width:none; overscroll-behavior:contain; touch-action: pan-y; -webkit-overflow-scrolling: touch; }
html.wk-compact .wk-col-left::-webkit-scrollbar { display:none; }
html.wk-compact .wk-card { top: 6.6rem; right: 1.8rem; }
html.wk-compact .wk-card .icon { font-size: 4.6rem; margin: 0; }
html.wk-compact .wk-card .desc { font-size: 1.5rem; }
html.wk-compact .wk-item { font-size: 1.75rem; }
html.wk-compact .wk-item.big { font-size: 2.05rem; }
html.wk-compact .wk-menu { gap: .5rem; }
html.wk-compact .wk-toasts.menu { bottom: 1.2rem; }
html.wk-compact .wk-layer.menu .wk-music { bottom: .4rem; }
/* main menu: two columns of big buttons under a smaller logo */
html.wk-compact .wk-logo-wrap { left: 1.8rem; top: 1.3rem; }
html.wk-compact .wk-logo { font-size: 4.7rem; }
html.wk-compact .wk-logo-sub { margin-top: .25rem; }
html.wk-compact .wk-tagline { display:none; }
html.wk-compact .wk-main-menu { left: 1.8rem; top: 10.6rem; width: 47rem; }
html.wk-compact .wk-main-menu .wk-menu { display:grid; grid-template-columns: 1fr 1fr; gap: .6rem 1.8rem; }
html.wk-compact .wk-main-menu .wk-row-wrap:first-child { grid-column: 1 / span 2; }
html.wk-compact .wk-main-menu .wk-item.sel { transform: skewX(-12deg) translateX(.4rem); }
html.wk-compact .wk-np { bottom: 3.8rem; left: 1.8rem; }
html.wk-compact .wk-l3 { right: 1.6rem; bottom: 4.2rem; }
html.wk-compact .wk-live { right: 1.4rem; top: 1rem; }
/* how to play */
html.wk-compact .wk-help { top: 6rem; left: 1.6rem; right: 1.6rem; gap: 1.4rem; bottom: 1rem; }
html.wk-compact .wk-help .wk-panel { max-height: 100%; overflow:hidden; padding: .8rem 1.2rem 1rem; }
html.wk-compact .wk-help .r { padding: .2rem .2rem; }
html.wk-compact .wk-help .b { margin-top: .5rem; font-size: 1.35rem; }
html.wk-compact.wk-touch .wk-help-btn { display:none; }
/* garage */
html.wk-compact .wk-garage-canvas { width: 54%; }
html.wk-compact .wk-garage-info { margin-top: .8rem !important; padding: .6rem 1.2rem !important; width: calc(100% - .6rem) !important; }
html.wk-compact .wk-garage-info .wk-stats { margin-top: .5rem; gap: .3rem 1rem; }
html.wk-compact .wk-garage-info .wk-h2 { font-size: 1.5rem; }
html.wk-compact.wk-touch .wk-sw { width: 2.7rem; height: 2.7rem; }
html.wk-compact.wk-touch .wk-swatches { grid-template-columns: repeat(8, 2.7rem); gap: .5rem; margin-top: .5rem; }
/* lobby: menu | drivers | chat side by side */
html.wk-compact .wk-code { font-size: 3rem; }
html.wk-compact .wk-lobby-col { width: 31rem !important; }
html.wk-compact .wk-lobby-drivers { left: 33rem !important; width: 37rem !important; top: 6.6rem !important; right: auto !important; }
html.wk-compact .wk-chat { right: 1.4rem; width: 29rem; bottom: .8rem; top: 6.6rem; height: auto; }
html.wk-compact .wk-chat .log { font-size: 1.35rem; }
/* phone keyboard open: the chat jumps into the visible strip above it */
html.wk-kbd .wk-chat { position:fixed; left: calc(var(--sal) + 1rem); right: calc(var(--sar) + 1rem); width:auto; top: calc(var(--vvt) + 6px); bottom:auto; height: max(9rem, calc(var(--vvh) - 12px)); z-index: 40; }
html.wk-kbd .wk-menu-row-input { position:relative; z-index: 40; }
/* results / podium / standings */
html.wk-compact .wk-res { top: 6.4rem; }
html.wk-compact .wk-res.dense .row { padding: 0 1.2rem; margin-bottom: .1rem; }
html.wk-compact .wk-res.dense .rk { font-size: 1.1rem; } html.wk-compact .wk-res.dense .num { font-size: 1.2rem; } html.wk-compact .wk-res.dense .pts { font-size: .95rem; }
html.wk-compact .wk-res.dense .hdr { padding-bottom: .1rem; }
html.wk-compact .wk-res.side { left: 1.6rem; width: 58rem; }
html.wk-compact .wk-standings { top: 6.4rem; right: 1.6rem; width: 30rem; }
html.wk-compact .wk-podium { bottom: 6rem; }
html.wk-compact .wk-pod .blk { font-size: 3.6rem; }
html.wk-compact .wk-pod.p1 .blk { height: 11rem; } html.wk-compact .wk-pod.p2 .blk { height: 7.5rem; } html.wk-compact .wk-pod.p3 .blk { height: 5.5rem; }
html.wk-compact .wk-foot { bottom: .8rem; }
/* loading */
html.wk-compact .wk-load-in .name { font-size: 4.6rem; }
html.wk-compact .wk-tire { width: 6.5rem; height: 6.5rem; }
/* pause */
html.wk-compact .wk-pause { top: 0; bottom: 0; margin-top: 0; display:flex; flex-direction:column; justify-content:center; } /* (its drop-in animation owns transform) */
html.wk-compact .wk-pause .wk-panel { padding: .9rem 1.6rem 1.1rem !important; }
html.wk-compact .wk-pause .wk-h1 { font-size: 2.6rem !important; }
html.wk-compact .wk-pause .wk-hint { margin-bottom: .5rem !important; }

/* ---------- HUD relayout while the touch controls are up ---------- */
html.wk-touch .wk-hud .wk-speedo { right:auto; left:50%; bottom: 0; width: 13rem; height: 13rem; transform: translateX(-50%); }
html.wk-touch .wk-hud .wk-nitro { display:none; } /* the NITRO button shows the tank */
html.wk-touch .wk-hud .wk-dmg { left:auto; right: calc(50% + 7rem); bottom: .5rem; }
html.wk-touch .wk-hud .wk-dmg svg { width: 3.6rem; height: 6.4rem; }
html.wk-touch .wk-hud .wk-dmg .hp .bar { width: 8.5rem; }
html.wk-touch .wk-hud .wk-mini { top: calc(14px + 40px * var(--tcs)); right: .6rem; width:auto; height: min(10.5rem, calc(100% - 46px - 270px * var(--tcs))); aspect-ratio: 1; }
html.wk-touch .wk-hud .wk-tricks { bottom: 28.5%; } /* just above the speedo */
html.wk-touch .wk-hud .wk-stunt-prompt { bottom: 31% !important; max-width: min(56vw, 40rem) !important; }
html.wk-touch .wk-hud .wk-aim { left: 53%; top: 1%; } /* above the eject prompt (bottom 31%) */
html.wk-touch .wk-toasts:not(.menu) { right:auto; left:50%; top: 7rem; transform: translateX(-50%); align-items:center; width: min(28rem, 56%); }
html.wk-compact.wk-touch .wk-hud .wk-stand { display:none; } /* TABLE button shows the full board */
/* phone: notices go to the free strip on the left (between the position badge and the steering thumb) */
html.wk-compact.wk-touch .wk-toasts:not(.menu) { left: 1.4rem; right:auto; top: 23rem; transform:none; align-items:flex-start; width: 19rem; }
html.wk-compact.wk-touch .wk-toasts:not(.menu) .wk-toast { max-width: 19rem; font-size: 1.05rem; }
/* phone: the 20-driver scoreboard fits the screen height */
html.wk-compact .wk-board { padding: .5rem 2rem .7rem; width: 54rem; }
html.wk-compact .wk-board .wk-h2 { font-size: 1.35rem; margin-bottom: .3rem !important; }
html.wk-compact .wk-board .row { padding: .02rem .8rem; font-size: .95rem; }
html.wk-compact .wk-board .row .num { font-size: 1.25rem; }
html.wk-compact .wk-layer:not(.menu) .wk-music { display:none; }
html.wk-compact .wk-hud .wk-msg { font-size: 3rem; max-width: 54rem; }
html.wk-compact .wk-hud .wk-msg.small { font-size: 2.2rem; }
html.wk-compact .wk-hud .wk-count { font-size: 10rem; }

/* ---------- on-screen driving controls ---------- */
html.wk-touch .wk-tc.on { display:block; position:absolute; inset:0; pointer-events:none; z-index: 5; --tca: .8; }
.wk-tc .off { display:none !important; }
.wk-tc-steer { position:absolute; left:0; top: 20%; bottom:0; width: 42%; pointer-events:auto; touch-action:none; }
.wk-tc-slider { position:absolute; left: calc(14px + 72px * var(--tcs)); bottom: calc(16px + 29px * var(--tcs)); width:0; height:0; opacity: var(--tca); }
.wk-tc-slider.float { bottom:auto; opacity: 1; }
.wk-tc-slider .trk { position:absolute; left: calc(-62px * var(--tcs) - 12px); width: calc(124px * var(--tcs) + 24px); top: calc(-9px * var(--tcs)); height: calc(18px * var(--tcs));
  transform: skewX(-14deg); background: rgba(21,18,31,.45); border: 3px solid rgba(255,255,255,.88); box-shadow: 3px 3px 0 rgba(21,18,31,.5); }
.wk-tc-slider .trk .ct { position:absolute; left:50%; top:-7px; bottom:-7px; width:3px; margin-left:-1.5px; background:#fff; }
.wk-tc-slider .trk .fl { position:absolute; top:0; bottom:0; left:50%; width:0; background: linear-gradient(90deg, var(--c), var(--m)); }
.wk-tc-slider .knob { position:absolute; left:0; top:0; width: calc(58px * var(--tcs)); height: calc(58px * var(--tcs)); border-radius:50%; transform: translate(-50%, -50%);
  display:flex; align-items:center; justify-content:space-between; padding: 0 calc(8px * var(--tcs)); font-size: calc(13px * var(--tcs)); color: var(--ink);
  background: radial-gradient(circle at 35% 30%, #fff 0, #ecebff 45%, #b7b0ff 100%); border: 3px solid var(--ink); box-shadow: 3px 3px 0 rgba(21,18,31,.55); }
.wk-tc-steer.down .knob { background: radial-gradient(circle at 35% 30%, #fff8c0 0, var(--y) 55%, #ffb000 100%); }
.wk-tc-slider .lb { position:absolute; left:-50px; width:100px; top: calc(-30px * var(--tcs) - 17px); text-align:center; font-family: var(--ft); font-size: 11px; letter-spacing:.08em; color:#fff; text-shadow: 2px 2px 0 var(--ink); }
.wk-tc-steer.down .wk-tc-slider .lb { display:none; }
.wk-tc.tilt .wk-tc-steer:not(.down) .wk-tc-slider { display:none; }
.wk-tc-tilt { display:none; }
.wk-tc.tilt .wk-tc-steer:not(.down) .wk-tc-tilt { display:block; position:absolute; left: calc(14px + 44px * var(--tcs)); bottom: 14px; width: calc(64px * var(--tcs)); opacity: var(--tca); }
.wk-tc-tilt .whl { width: calc(64px * var(--tcs)); height: calc(64px * var(--tcs)); border-radius:50%; border: calc(7px * var(--tcs)) solid #fff; box-shadow: 3px 3px 0 rgba(21,18,31,.55), inset 0 0 0 2px var(--ink); position:relative; background: rgba(21,18,31,.35); }
.wk-tc-tilt .whl i { position:absolute; left:50%; top:-2px; bottom:50%; width: calc(7px * var(--tcs)); margin-left: calc(-3.5px * var(--tcs)); background: var(--y); }
.wk-tc-tilt .lb { margin-top:4px; margin-left:-30px; width: calc(64px * var(--tcs) + 60px); text-align:center; font-family: var(--ft); font-size: 10px; color:#fff; text-shadow: 2px 2px 0 var(--ink); white-space:nowrap; }

.wk-tc-btn { position:absolute; pointer-events:auto; touch-action:none; display:flex; flex-direction:column; align-items:center; justify-content:center; color:#fff; font-family: var(--ft);
  text-shadow: 2px 2px 0 var(--ink); opacity: var(--tca); border: 3px solid rgba(255,255,255,.92); box-shadow: 4px 4px 0 rgba(21,18,31,.55); transition: transform .05s, opacity .08s; }
.wk-tc-btn::before { content:''; position:absolute; inset:-8px; }
.wk-tc-btn b { font-weight:normal; font-size: calc(15px * var(--tcs)); line-height:1; letter-spacing:.02em; position:relative; }
.wk-tc-btn small { font-family: var(--fn); font-size: calc(14px * var(--tcs)); letter-spacing:.06em; line-height:1; margin-top: 3px; position:relative; text-shadow: 1px 1px 0 var(--ink); white-space:nowrap; }
.wk-tc-btn.down { opacity:1; }
.wk-tc-btn.pedal { border-radius: 16px 16px 10px 10px; transform: skewX(-6deg); }
.wk-tc-btn.pedal.down { transform: skewX(-6deg) scale(.95); box-shadow: 1px 1px 0 rgba(21,18,31,.55); }
.wk-tc-btn.gas { right:12px; bottom:12px; width: calc(96px * var(--tcs)); height: calc(150px * var(--tcs)); background: linear-gradient(180deg, rgba(156,242,26,.6), rgba(40,150,20,.5)); }
.wk-tc-btn.gas.down { background: linear-gradient(180deg, rgba(205,255,110,.97), rgba(90,210,30,.95)); }
.wk-tc-btn.brake { right: calc(24px + 96px * var(--tcs)); bottom:12px; width: calc(90px * var(--tcs)); height: calc(112px * var(--tcs)); background: linear-gradient(180deg, rgba(255,45,60,.6), rgba(160,10,30,.5)); }
.wk-tc-btn.brake.down { background: linear-gradient(180deg, rgba(255,120,120,.97), rgba(220,20,40,.95)); }
.wk-tc-btn.hand { right: calc(24px + 96px * var(--tcs)); bottom: calc(24px + 112px * var(--tcs)); width: calc(90px * var(--tcs)); height: calc(54px * var(--tcs)); border-radius: 12px; transform: skewX(-6deg);
  background: linear-gradient(180deg, rgba(255,210,26,.6), rgba(220,140,0,.5)); }
.wk-tc-btn.hand b { font-size: calc(13px * var(--tcs)); }
.wk-tc-btn.hand small { font-family: var(--ft); font-size: calc(10px * var(--tcs)); margin-top: 2px; }
.wk-tc-btn.hand.down { background: linear-gradient(180deg, rgba(255,235,120,.97), rgba(255,170,0,.95)); transform: skewX(-6deg) scale(.95); }
.wk-tc-btn.round { border-radius:50%; }
.wk-tc-btn.nitro { right: calc(12px + 8px * var(--tcs)); bottom: calc(24px + 150px * var(--tcs)); width: calc(80px * var(--tcs)); height: calc(80px * var(--tcs)); background: radial-gradient(circle, rgba(25,90,170,.62), rgba(10,40,110,.55)); }
.wk-tc-btn.nitro .ring { position:absolute; inset:-3px; border-radius:50%; background: conic-gradient(var(--c) calc(var(--lvl, 0) * 1turn), rgba(255,255,255,.12) 0);
  -webkit-mask: radial-gradient(circle, transparent 60%, #000 62%); mask: radial-gradient(circle, transparent 60%, #000 62%); }
.wk-tc-btn.nitro.full { box-shadow: 4px 4px 0 rgba(21,18,31,.55), 0 0 18px rgba(25,211,255,.95); }
.wk-tc-btn.nitro.down, .wk-tc-btn.nitro.act { background: radial-gradient(circle, rgba(184,246,255,.98), rgba(25,211,255,.95)); color: var(--ink); text-shadow:none; transform: scale(.95); }
.wk-tc.eject .wk-tc-btn.nitro { width: calc(96px * var(--tcs)); height: calc(96px * var(--tcs)); right: 12px; background: radial-gradient(circle, rgba(255,47,160,.68), rgba(170,20,110,.6)); }
.wk-tc.eject .wk-tc-btn.nitro .ring { display:none; }
.wk-tc.eject .wk-tc-btn.nitro b { font-size: calc(17px * var(--tcs)); }
.wk-tc.eject .wk-tc-btn.nitro.hot { animation: wkTcPulse .55s ease-in-out infinite; opacity:1; }
.wk-tc.eject .wk-tc-btn.nitro.down { background: radial-gradient(circle, #fff6b0, var(--y)); color: var(--ink); }
@keyframes wkTcPulse { 0%,100% { box-shadow: 4px 4px 0 rgba(21,18,31,.55), 0 0 0 0 rgba(255,47,160,.9); } 50% { box-shadow: 4px 4px 0 rgba(21,18,31,.55), 0 0 0 10px rgba(255,47,160,0); } }
.wk-tc-top { position:absolute; right:6px; top:6px; display:flex; gap:6px; pointer-events:none; }
.wk-tc-btn.sm { position:relative; width: calc(46px * var(--tcs)); height: calc(40px * var(--tcs)); border-radius: 9px; border-width: 2px; background: rgba(var(--pb), .7); box-shadow: 3px 3px 0 rgba(21,18,31,.5); }
.wk-tc-btn.sm::before { inset:-3px; }
.wk-tc-btn.sm b { font-family: var(--fb); font-size: calc(15px * var(--tcs)); }
.wk-tc-btn.sm small { font-family: var(--ft); font-size: calc(9px * var(--tcs)); margin-top: 2px; letter-spacing:.04em; }
.wk-tc-btn.sm.down { background: var(--y); color: var(--ink); text-shadow:none; transform: scale(.93); }
.wk-tc-btn.sm.pause { background: rgba(255,45,60,.78); }

/* ---------- phone held upright ---------- */
html.wk-portrait .wk-rotate { display:flex; position:fixed; inset:0; z-index: 100000; flex-direction:column; align-items:center; justify-content:center; gap: 14px; pointer-events:auto;
  background: repeating-linear-gradient(-55deg, #ffd21a 0 22px, #ffc000 22px 44px); color: var(--ink); font-family: var(--ft); text-align:center; padding: 24px; }
.wk-rotate .ph { width: 70px; height: 120px; border: 7px solid var(--ink); border-radius: 14px; position:relative; animation: wkTcRot 1.6s ease-in-out infinite; background: var(--m); }
.wk-rotate .ph i { position:absolute; left:50%; bottom:6px; width:16px; height:4px; margin-left:-8px; background: var(--ink); border-radius:2px; }
.wk-rotate .tx { font-size: 22px; line-height: 1.1; }
.wk-rotate .sb { font-family: var(--fn); font-size: 18px; letter-spacing:.06em; }
@keyframes wkTcRot { 0%,25% { transform: rotate(0); } 55%,85% { transform: rotate(-90deg); } 100% { transform: rotate(0); } }
`;

let injected = false;
export function injectTouchStyles() {
  if (injected) return;
  injected = true;
  const st = document.createElement('style');
  st.id = 'wk-touch-styles';
  st.textContent = TOUCH_CSS;
  document.head.appendChild(st);
}
