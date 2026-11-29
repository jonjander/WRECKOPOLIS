# WRECKOPOLIS — överlämning (2026-11-28 08:20, uppdaterad 08:45)

## Uppdatering 2026-11-29 11:00 (aktuellt läge)
- Release build 202611291003: `release/Wreckopolis.zip` (exe, update-signerad, 13 låtar) + `release/Wreckopolis-web.zip` / `release/web` (PWA, samma build). Ingen agent eller worktree kvar.
- Ihopslaget sedan 15:00 (handoffs i `docs/handoff/`): FIX-FOREST (pinecrest, amberwood), FIX-EJECTSTUNTS (curling, fieldgoal, ringoffire, skijump, darts), FIX-DRIVESTUNTS (hillclimb, precision – egen DriveChallengeMode), FIX-STUNTFLOW (hopp i luften, stopräcke i st.f. autolaunch, S-kurva/hinder-ansats, omgångar + tie-break), FIX-DERBY2 (greppigare/snabbare derby, parkinglot, figure8, skydeck), FIX-AIGHOST (CPU SKILL easy/normal/hard/adaptive, spök-respawn), FIX-PERF3 (prop-smack ur Rapier-queryn, cheapHandleSync), FIX-AUDIO (inga ljudavbrott), FIX-CARS (2,15× detalj, skinned mesh 4 draws/bil, LOD, krock-deformation), FIX-WEB (PWA, WebRTC-crossplay med exe, kvalitetsoberoende folk-id:n), FIX-TOUCH (iPhone-kontroller).
- Webb: ägaren hostar `release/web` själv på Netlify (dra mappen). Lokal test: `node scripts/serve-web.mjs [--https]`. iPhone i Låst läge saknar WebAssembly -> spelet visar instruktion (undanta sidan från Låst läge).
- Öppet: Sky Deck-AI kör ibland av kanten själv (AIDriver._edgeGuard); EASY bara ~7 % långsammare än HARD; inget testat på riktig iPhone än.

## Uppdatering 15:00
- Ihopslaget i main sedan 10:35 (handoffs i `docs/handoff/`):
  - FIX-AUTOUPDATE: signerad P2P-självuppdatering (Ed25519). Privat nyckel: `%APPDATA%\Wreckopolis-dev\update-signing-key.pem` (UTANFÖR repot, måste säkerhetskopieras, får aldrig delas). `scripts\release.ps1` stämplar build-nummer och signerar automatiskt. Första releasen med uppdateraren måste delas som zip.
  - FIX-NETVIS: fjärrbilar frös vid klockhopp (replikering använder nu lokal monoton klocka, `net.localTime()`), envägs-LAN-fallback, ~29 % mindre uppström, `--netStats`.
  - FIX-GHOSTS: live-spöken i stunts (kanal `gst`), namnskyltar över andra människor, distinkta standardfärger.
  - FIX-NORESPAWN: beständig befolkning (dödade kommer aldrig tillbaka), kroppar/blod/skrot ligger kvar, kill- och prop-break-synk, prop-placering utan överlapp (0 på alla banor), "unpin" mot fastnade bilar.
  - FIX-HITCH: prewarm av shaders/texturer/fysik bakom laddningsskärmen, break-budget per fysiksteg, poolat ljud, `--spikeProf`, `--crashTest`.
  - FIX-DERBY: väggar ger skada, snabbaste bilen får skademultiplikator (×0,4 själv / ×2,0 offret vid 36 km/h skillnad), ×1,9 bil-bil-skada, lättare att svänga (radie 35 km/h 15,9 → 8,9 m), backfix i alla lägen, ramper körbara från sidan. Allt derby-specifikt via `ctx.derby`.
  - Lead: inga nitro i stunts (bilens egen fart räknas), shader-diskcache på för huvudinstansen.
  - FIX-HITCH2: poolade debris-kroppar + "flyers" (skriptade skrotbitar i luften, fysikkropp vid landning), ragdoll/hund-pooler, max 2 blast-launches per frame, HUD-animationer utan tvingad layout, stunt-prewarm. Derby-krocktest 1600x900: p99 17,1 ms, max 26 ms, 0 frames > 33 ms.
- Inga agenter eller worktrees kvar. Release-build 202611281341 delades ut (första med P2P-uppdatering); efterföljande build med HITCH2 byggd direkt efter.
- Öppet beslut: `--ccd=hybrid` (Car.js `CCD_MODE`) tar bort bil-krypning mot lätta props men gör branta backar (>25°) svåra från låg fart; default är full CCD + props.js-unpin.

## Uppdatering 10:35
- ALLT är ihopslaget i main; inga agenter eller worktrees kvar (bara `C:\Git\PerfectCarGame`).
- Release byggd 10:33: `release/Wreckopolis.zip` (176,6 MB, 13 låtar, musik även inbyggd). Röktestad ur zippen.
- Ingick sedan förra releasen: fix av heading för fjärrbilar (multiplayer), lättare att svänga, nitro håller bilen stabil, props upp till 300 kg påverkar inte bilen, explosioner max 2 m lyft och 2 % skada, stunts: håll Ctrl = slowmo + pendlande mätare, släpp = eject, oändlig nitro i stunts, lugnare ragdoll, texter får plats.
- Kvar att titta på: hur lugn ragdollen ser ut (bara bedömd på skärmdumpar), tunnkedjor går igång oftare nu, pickup/skåpbil kan välta efter bilkontakt, ~1 % kvarvarande heading-avvikelse när två fjärrbilar trycker mot varandra.

## Uppdatering 10:00
- Blood mode ihopslagen i main. Release byggd ~09:55 (`release/Wreckopolis.zip`, 176 MB): musiken ligger både i `music/` bredvid exe:n OCH inbyggd i appen (`package.json` build.extraResources → resources/music, används om mappen bredvid exe:n saknar låtar). Verifierat: portable-exe ur zippen spelar musik.
- TESTLÄGE: alla körningar med testflaggor (--timeout/--exitAfter/--quick/--dev/--shot/--host/--join ...) är ljudlösa, ligger utanför skärmen utan fokus och använder egen userData (`instance-testN`). Användaren spelar annat under tiden — kör ALDRIG med --visible och håll nere antalet samtidiga instanser.
- Agenter igång (worktrees `C:\Git\wreck-wt-*`): FIX-HANDLING (överstyrning/understyrning, nitro-styrning, props påverkar inte bilen, explosioner max 2 m lyft + 2 % skada), FIX-NETFIX (fel heading på andra spelarens bil), FIX-STUNTS2 (Ctrl håll = slowmo + pendlande mätare, släpp = eject; långsammare mätare; mindre sprattlig ragdoll; oändlig nitro i stunts), FIX-UITEXT (text som inte får plats).
- Användarfeedback som återstår efter dessa: inget utöver listan ovan.

## Uppdatering 09:20
- TESTRELEASE byggd 09:13 från main (utan blood mode): `release/Wreckopolis.zip` (142,5 MB, 13 låtar). Röktestad ur zippen; musiken spelas.
- 2D-publiken på läktarna är borttagen (tomma stolsrader). 2D-fotgängarna är borta (art runda 2).
- Testinställningar i `%APPDATA%\Wreckopolis` rensade 09:20; gör om efter blood mode-releasen.
- Kvar: slå ihop `polish/blood` när agenten är klar (~10:15), regressionstest, ny release med `scripts/release.ps1`.
- Kosmetiskt: menyns bakgrundsrace visar ibland en blek BOOM CAM-bild de första ~10 s (tunnor nära start).

## Uppdatering 08:45
- `polish/art` (runda 1+2) och `polish/stunts` är ihopslagna i main. Nitro ligger på Ctrl.
- `polish/stunts` ihopslagen 08:50. Agenter igång: ART (i `p-art`: `track.crossings`, derby-tunnor, rampkanter, explosiva hörn; klar ~09:30), BLOOD MODE (ny gren `polish/blood` i `C:\Git\wreck-wt\p-blood`; första version ~09:45, klar ~10:15).
- Därefter: slå ihop allt, regressionstesta, kör `powershell -ExecutionPolicy Bypass -File scripts/release.ps1` (bygger exe + `release/Wreckopolis.zip` med `music/`-låtarna från repots `music/`-mapp). Användaren vill ha releasen med de 13 nya låtarna i `music/`.

Läs först `docs/ARCHITECTURE.md` (konventioner, modulägare, eventkatalog) och `docs/handoff/*.md` (en per modul).
Testflaggor står överst i `src/game/debug.js`. Bygg med `node build.mjs`, kör med `node_modules\electron\dist\electron.exe . <flaggor>`.

## Läget
- `main` (commit `0e3fb9b`) är spelbar: 4 racebanor + derbyarena, 6 stuntgrenar, WRECK CUP, multiplayer (LAN/WebRTC/ip), meny/HUD, ljud, effekter.
- `release/Wreckopolis.exe` är byggd 05:18 från ett ÄLDRE main (före polish/feel, polish/flow och derbyfixen). Den måste byggas om.
- Två polish-grenar är INTE ihopslagna. Agenterna dog av spend limit kl ~06:15, arbetet är ogranskat av mig:
  - `polish/art` (worktree `C:\Git\wreck-wt\p-art`, HEAD `21df3a2`, rent träd, 12 commits). NaN-fixen i nitroflammans shader, fotgängar-sprites och fågelflockar, flaggor, ångventiler, tunnpyramider i kurvor, kraftigare explosionskast, docks-ljus, kvalitetsnivåer för bilar. Handoff: `docs/handoff/POLISH-ART.md` på grenen.
  - `polish/stunts` (worktree `C:\Git\wreck-wt\p-stunts`, HEAD `52699b8`, 8 commits + OCOMMITTADE ändringar i `src/modes/stunts/StuntMode.js` och `events.js`). Stadionshow, flygkamera, poängpopups, balans. Agenten var mitt i ett steg; granska diffen innan commit.

## Kvar att göra, i ordning
1. Granska och slå ihop `polish/art`: `git merge --no-ff polish/art`. Möjlig konflikt i `src/fx/post.js` (jag lade in sanitize-passet på main, art ändrade samma pass).
2. Granska den ocommittade diffen i p-stunts, committa eller kasta, slå ihop `polish/stunts`. Kör alla 6: `--quick=stunt --stunt=longjump|highjump|bowling|darts|hoops|skipping --autodrive`.
3. Regressionstest efter merge: race med `--ai=19 --autodrive` på downtown/suburbs/docks/boardwalk, derby, `--uiTest`, `--quick=cup`, `node src/net/test/*.mjs`, `src/net/test/multi.ps1`.
4. Kända öppna buggar:
   - Derby (scrapbowl): tunnrader kedjeexploderar direkt efter start och vänder bilar. Flytta/glesa tunnor nära spawnringen (`src/world`).
   - Hoppramper saknar sidokanter; halvträff välter bilen (`src/world`).
   - Downtown har få explosiva tunnor nära racinglinjen (kan vara löst i polish/art).
   - `mode.start()` anropas två gånger per event (ofarligt, dubbel logg).
   - `--dev=vehicle --route=5` börjar med att backa.
   - Chatt och rumskod kräver tangentbord (ej handkontroll).
   - Ljudet är aldrig avlyssnat av någon, bara mätt. Behöver en mänsklig lyssning.
   - Internet-spel bakom två strikta NAT:er kan misslyckas (ingen TURN).
5. Bygg slutlig exe: `node build.mjs --prod` och `npx electron-builder --win dir portable` (sätt `$env:CSC_IDENTITY_AUTO_DISCOVERY='false'`). Röktesta `release\Wreckopolis.exe --quick=race --autodrive --exitAfter=12 --timeout=60`.
   Skapa sedan `release/Wreckopolis.zip` med exe:n — användaren vill ha en zip vid VARJE release.
6. Rensa testinställningar så första starten blir ren: ta bort `%APPDATA%\wreckopolis\settings.json` (och `%APPDATA%\Wreckopolis\instance-*`). Just nu ligger testvärden där (bil, namn m.m.).
7. Städa worktrees. VARNING: kör `cmd /c rmdir C:\Git\wreck-wt\p-X\node_modules` FÖRST, sedan `git worktree remove`. Annars raderas huvudprojektets `node_modules` via junction (hände i natt).

## NY FEATURE (beställd av användaren 08:15): "Blood mode"
En inställning (Options) som slår på fotgängare och hundar som rör sig på banorna och går över vägen.
- De ska gå sönder stegvis när man kör på dem: första träffen bryter armar/ben (slappa, felvinklade lemmar), nästa träff kan slita loss en lem.
- Däcken ska lämna blodspår efter att man kört över dem.
- PÅ som standard (beslutat av användaren 08:25).
- Personer och hundar ska vara 3D-ragdolls som föraren, INTE 2D-sprites (användaren 08:55). 2D-fotgängarna i `src/world/life.js` tas bort från trottoarerna; blood-agentens 3D-gångare ersätter dem. Med blood mode av: 3D-gångare på trottoarerna som kan knuffas omkull, utan blod och utan att gå över vägen. `settings.gore` finns redan (styr blodstänk på ragdolls).
Byggstenar som redan finns:
- `src/ragdoll/Ragdoll.js` + `character.js`: 11 kroppar med leder; `rd.joints` kan tas bort för att lossa lemmar. Klarar ~10 samtidiga, så använd billiga sprite/kinematiska gångare tills de träffas och byt då till ragdoll (pool).
- `polish/art` har redan fotgängar-sprites som springer undan (ambient life); de kan bli gångarnas "levande" läge.
- `src/fx`: `fx.blood()`, blod-decals och `skidmarks.js` (band per hjul; lägg till röd färg/"blodiga däck"-timer per hjul).
- Eventen `ragdoll:impact` ger redan ljud (grymtningar) och blod.
- Hund: finns ingen modell; behöver egen enkel ragdoll (kropp, huvud, 4 ben, svans).
- Banans mittlinje/bredd: `track.path.sample(t)` → position, right, width; använd för övergångsställen (seedad RNG, `makeRng`).
- Multiplayer: gångare måste vara deterministiska per seed eller ägas av ledaren; träffar bör skickas som `replicator.sendEvent`.
- Lägg inställningen i `src/core/settings.js` (DEFAULTS) och Options-skärmen i `src/ui/screens.js`.

## Övrigt
- Användarens krav finns i `docs/ARCHITECTURE.md` under "USER HARD REQUIREMENTS" (ljust, tryckvågor, aldrig fastna i multiplayer).
- `release/Wreckopolis.zip` och `.7z` (08:13–08:17) skapades av användaren från den gamla exe:n.
