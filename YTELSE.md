# Ytelse og live: målinger og endringer (29.12.2026)

## Målt

Testoppsett:
- Lagrede, ekte ESPN-svar.
- Mobilnett: 250 ms forsinkelse og 2 MB/s, og én liga svarer tregt (1,5 s).
- Svartidene er målt mot ESPN: 160–400 ms per liga og 280 ms for en kampside.

| Måling | Før | Etter |
|---|---|---|
| Første kamp vises | 2,17 s | **0,86 s** (fra lagret liste: straks) |
| Bytte dag (I morgen / I dag) | 1,5 s | **0,03–0,04 s** |
| Live-poll (scoreboard) | hvert 15 s | **hvert 5 s** (= ESPNs hurtigbuffer) |
| Største ventetid før nytt mål vises | ~15 s + kampside | **~5 s** + kampside |
| Kampsider (425 KB) per minutt, 1 fulgt kamp | 5 | **2**, og straks ved nytt mål eller kort |
| Data per minutt, 1 fulgt kamp | 2,26 MB | 1,83 MB |
| Tegning av hele siden | hver henting | bare når noe er endret, maks 2,2 ms |
| Kampklokke | «60'» | **60:02**, tikker hvert sekund |

## Årsaker som ble rettet
1. **Dobbel oppstart.** `fullSweep()` og `loadTips()` ble startet to ganger, slik at det gikk 28 forespørsler i stedet for 14. `S.run` var også feil.
2. **Siden ventet på den tregeste ligaen.** Nå tegnes hver liga så snart den har svart.
3. **Dagbytte tømte alt og hentet på nytt.** Nå har hver dag sitt eget mellomlager, i minnet og i `localStorage`. Gårsdagen og morgendagen hentes på forhånd.
4. **Kampsiden (425 KB) ble hentet hvert 15. sekund, én kamp om gangen.** Nå oppdager siden mål og kort i den lille scoreboard-fila. Kampsiden hentes da straks, og ellers hvert 30. sekund, parallelt og aldri dobbelt.
5. **Hele listen ble tegnet på nytt ved hver henting.** Nå samles tegningen i én frame, og HTML-en skiftes bare når den er endret. Klokkene oppdateres hver for seg.

## WebSocket og SSE
ESPN har ingen åpen WebSocket- eller SSE-strøm, og GitHub Pages kan bare levere statiske filer. Polling hvert 5. sekund er derfor det raskeste kilden gir. ESPN mellomlagrer svarene i 5 sekunder, så det hjelper ikke å spørre oftere.

## Navigasjon
- `#m-<id>` åpner en kamp, og tilbakeknappen virker.
- På mobil åpnes kampen i full skjerm, med «← Alle kamper» øverst.
- Kampsiden begynner å lastes når fingeren treffer raden.
- Live-oppdateringene fortsetter i bakgrunnen mens du navigerer.

## Markeder
- Modellen er en Poisson-modell tilpasset Norsk Tippings H/U/B-odds, med marginen fjernet.
- Underveis i kampen bruker den gjenstående tid, stillingen og røde kort.
- Den gir sannsynlighet, rettferdig odds og risiko for kampresultat, dobbelsjanse, begge lag scorer, over/under 1,5/2,5/3,5 og neste mål.
- Verdi regnes bare ut med Norsk Tippings odds før avspark. Live-odds hentes ikke, og verdi vises aldri med gamle odds.
