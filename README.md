# WRECKOPOLIS

Lågpolygonigt 90-talsracing med krockar, nitro, förstörelse, förare som flyger genom vindrutan, stuntgrenar och
P2P-multiplayer för upp till 20 spelare. Ingen server och ingen konfiguration behövs.

## Starta
- **`release/Wreckopolis.exe`** — en fristående exe (packar upp sig vid start, tar några sekunder).
- **`release/win-unpacked/Wreckopolis.exe`** — snabbare start (hela mappen behövs).
- **Musik:** lägg mp3/ogg/wav/m4a/flac i mappen `music/` bredvid exe-filen. Låtarna spelas i slumpad ordning.
  Är mappen tom spelas spelets egen genererade punkradio.

## Kontroller
| | Tangentbord | Handkontroll |
|---|---|---|
| Gas / Broms-back | W / S (eller pilar) | RT / LT |
| Styr | A / D (eller pilar) | Vänster spak |
| Nitro | Ctrl / N | A |
| Handbroms | Space | X |
| Titta bakåt | B / Q | B |
| Återställ bil | R | Y |
| Kasta ut föraren (stunts) | E | RB |
| Kamera | C | Back/View |
| Paus / meny | Esc | Start |
| Resultattavla | Tab | Back |
| Helskärm | F11 | |

## Multiplayer
- **Host:** Multiplayer → Host Game. Du får en rumskod på 5 tecken.
- **Join:** spel på samma nätverk (LAN) syns automatiskt i listan. Över internet skriver du in rumskoden
  (WebRTC, ingen portöppning behövs). Det går också att ansluta direkt med `ip:port`, till exempel via Tailscale eller ZeroTier.
- Alla klienter har hela speltillståndet. Om värden försvinner tar nästa spelare över direkt. Om en spelare
  tappar anslutningen kör en AI vidare med bilen, och spelaren får tillbaka den när den ansluter igen.
- Första gången kan Windows-brandväggen fråga om nätverksåtkomst. Tillåt den för LAN-spel.

## Utveckling
```
npm install
node build.mjs            # bygg dist/game.js
npx electron .            # kör
npm run dist              # bygg release/ (exe)
```
Arkitektur och moduler finns i `docs/ARCHITECTURE.md`. Testflaggor står i `src/game/debug.js`.
