# FIX-UITEXT: text that didn't fit its dialogs

Owner: UI (branch `fix/uitext`). Files: `src/ui/{styles,screens,hud,menu,UI,fakeData}.js`, and a new `src/ui/uisweep.js`.
I did not touch the stunt panel or eject-prompt section of `hud.js`; another agent is reworking it.

## How it was found: `--uiSweep`

```
node build.mjs
node_modules\electron\dist\electron.exe . --uiSweep --noAttract --width=1280 --height=720 --timeout=160
#   optional: --sweepOnly=lobby,results   --sweepOut=scratch/sweep/x
```

The sweep is a single, silent electron run. It walks every screen and HUD state using worst-case text:
- names: 24-character names (`WWWW…`, the network maximum), "Bartholomew Thunderbolt"
- lobby and results: 20 drivers
- every loading tip, the loading escape hatch, every quick-race track and stunt card, every garage car, every main-menu description
- the lower-third driver card, a long music title and long toasts
- LAN rooms with long host names and a long `net:status` line
- cup results with the standings and NEXT UP card, the armed quit labels
- HUD: race, derby, stunt, spectate, board, combo end and countdown, with a 9-trick combo ("HYDRANT HAVOC ×3 + BENCH PRESS + …") and long callouts

At each step it screenshots to `scratch/sweep/<w>x<h>/NN_step.png` and runs a DOM check. The check reports:
- `clipX` / `clipY`: content clipped by `overflow:hidden`
- `spillX`: text wider than its own box
- `outsideBox`: text sticking out of the nearest panel or pill that has a background
- `cutByParent`: text cut by a clipping ancestor
- `offscreen`: text outside the viewport
- `[overlap]`: HUD essentials, toasts, callouts and tricks overlapping each other

Ellipsis truncation is logged but not counted as an issue. The run ends with `[sweep] DONE issues=N`.

**Result:** issues=0 at 1280×720, 1600×900 and 1920×1080. The only ellipses left are on 18+ character names in narrow columns (HUD ticker, stunt leaderboard, side lists). `--uiTest` still passes (fails=0).

## What overflowed, and the fix

| Where | Problem | Fix |
|---|---|---|
| **Lobby, 13–20 drivers** | The list ran off the bottom of the screen and under the footer hints. The status line ("3/4 READY · YOU'RE THE LEADER…") was off-screen. | `.wk-list.dense` (compact rows) when there are more than 12 players. All 20 rows and the status line now fit above the footer. |
| **Tall skewed panels** (help, lobby drivers card, cup, quick race, multiplayer, options cards, Tab board) | The content is unskewed (upright) inside a −8° panel. On a 30–50rem tall panel, the top-left and bottom-right corners of the text hung up to about 2.8rem past the slanted edge, e.g. "ACTION" and "RACE STANDINGS". | The panel lean is now a variable (`--sk`). Cards, help panels and the board use −3.5°; short panels keep −8°. The unskew and `wkPanelPop` use the same variable. The board also got more side padding. |
| **Results** | A long name pushed the car name out entirely (both were in one ellipsis span). With 20 drivers the table ran off-screen. | Name and car are separate flex children: the car shrinks first, then the name gets an ellipsis. `.wk-res.dense` is used for more than 12 rows. |
| **Podium** | Names were cut to one line ("MAXIMILIANA C…"). The 4th–10th list was too narrow and its rank column misaligned at "10TH". | Names wrap to 2 lines (line-clamp) before any ellipsis. The list is now 28rem wide with a fixed-width rank column. |
| **Tab scoreboard** | A 24-character name widened its own row's grid, so GAP, PING and PTS moved out of their columns. | Grid uses `minmax(0,1fr)` and the name cell has an ellipsis. |
| **Trick and combo text** | With 2-line clamping and "last 5 groups", long names hid the newest trick (the most important one) below the clamp. | Groups are picked newest-first within a ~72-character budget (still at most 5, with a leading "…"). The latest trick is always visible. |
| **HUD big callouts** (`.wk-msg`) | `white-space:nowrap`, so long callouts ("X WRECKED Y!") could run off-screen or under the toasts. | They now wrap (balanced) with max-width 60rem, so they stay clear of the right-hand toasts. |
| **Menu select values** | A long value (LAN host name, KICK target) ran out of the row past the ▶ arrow. | `.wk-vtxt` has an ellipsis and the arrows never shrink. The LAN label now shows the count first ("19/20 · HOST…"), so the ellipsis falls on the name. |
| **Pause, cup quit armed** | "QUIT CUP? PROGRESS IS LOST" overflowed the 30rem pause panel. | The label is now "REALLY QUIT CUP?". A warning toast says progress is lost. |
| **Pause summary tag** | Wrapped inside a bit ("12TH OF / 20"). | Bits are joined with non-breaking spaces, so lines only break at the separators. The tag text is balanced. |
| **Toasts in menus** | Top-right toasts covered the right-hand setup and preview cards (cup playlist, help BASICS). | In menus, toasts sit bottom-center above the footer. In game they stay top-right below the minimap, now max 28rem wide with wrapping. |
| **Music slide-in** | Its position (bottom 12rem, meant for the HUD) covered the main-menu description and the left columns. Long titles grew without limit. | Menus: it sits on the footer line, one line with an ellipsis. HUD: max 40rem and wraps. It is skipped on the main menu, which already has its own now-playing chip. |
| **Lower-third driver card** | No width limit. | Max 36rem with ellipsis on the name and car lines. The line-height change also avoids clipping Teko glyphs. |
| **Loading** | The event name used `nowrap`. Once the escape hatch appeared, it collided with a long top line ("WRECK CUP · EVENT 3 OF 5 · INFLATING THE AIRBAGS (JUST KIDDING)…" plus pips). | The name wraps within the 7% margins. The escape hatch moved below the top line. |
| **HUD standings ticker** | 17rem was too narrow for normal names ("SIR WRECKS-A-LO…"). | Widened to 19rem. 16-character names fit; longer names get an ellipsis. |
| **Text inputs** | 15rem could not show a 16-character Bungee name (the garage name limit). | Widened to 19rem. |

## Notes for other agents
- **STUNTS (stunt panel / eject prompt in `hud.js`, not touched):** `.wk-stunt-prompt` is `white-space:nowrap` at 2rem, and 2.8rem when `.hot`, centered with `translateX(-50%)`. A long prompt can run off both sides. Suggest `max-width: 90vw; white-space: normal; text-wrap: balance`. The stunt leaderboard (`.wk-stunt .lb .wk-srow .nm`) gives 24-character names an ellipsis, which is acceptable. `--uiSweep` covers the stunt HUD (phase `aim`), so you can re-check after your rework.
- `--uiSweep` swaps `game.mode` and `game.session` for fakes during its HUD and cup-results steps. It is debug-only and quits when done.
