# Live fotball

En liveside for fotball i stil med Flashscore. Den henter data rett fra ESPNs åpne fotball-JSON.

- `index.html`: oppsett og stil
- `app.js`: henting, varsler og visning
- `espn.js`: tolker ESPN-dataene. Fila har ingen DOM-kode, så den kan testes i Node

## Kjøre siden
Sidene må lastes fra en webserver, ikke åpnes som fil:

    python3 -m http.server 8000      # åpne http://localhost:8000

Siden kan også legges ut på GitHub Pages eller en annen statisk vert. En Claude-artifact fungerer ikke, fordi den ikke får hente data fra andre nettsteder.

## Slik henter siden data
- Alle ligaene sjekkes hvert 2. minutt.
- Ligaer med kamper som pågår, eller som starter innen 15 minutter, sjekkes hvert 15. sekund.
- Hendelser hentes hvert 15. sekund, men bare for kamper du følger og kampen du har åpen.
- Er kilden nede, prøver siden igjen hvert 20. sekund.
- ESPN mellomlagrer svarene i omtrent 5 sekunder.

## Dubletter og feil varsler
- Hver hendelse har en egen ID fra ESPN, og ID-ene som allerede er vist lagres i nettleseren (`localStorage`).
- Første gang en kamp lastes, regnes alt som allerede har skjedd som sett. Du får derfor ikke varsel om gamle mål.
- Et mål som VAR annullerer, vises som en egen hendelse i tidslinjen: «Mål annullert».

## Kilde og vilkår
ESPNs JSON er ikke et offisielt, dokumentert API, og det følger ingen avtale om oppetid med det. Bruk det bare privat og ikke kommersielt, og ikke send mange forespørsler.

ESPN leverer ikke xG, så siden skriver «ikke tilgjengelig» der.

Skal du ha en betalt og dokumentert kilde, er API-Football det beste alternativet. Du må da bytte ut `espn.js`.
