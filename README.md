# Windrose EFB

A lightweight electronic flight bag web app with live aviation data, built to run on older iPads (Safari 15).

- **Map**: FAA VFR/IFR charts, radar, METAR flight categories, SIGMETs/G-AIRMETs, TFRs, PIREPs, ADS-B traffic, GPS own-ship
- **Airports**: live METAR/TAF, runways with wind components, frequencies, FAA procedure PDFs
- **Flights**: route planning with live winds aloft, navlog, fuel check, terrain profile
- **Imagery, Logbook, Weight & Balance, ScratchPad**

## Run

```bash
npm install
npm start
```

Open `http://localhost:8080` on the Mac, or the LAN address printed at startup on the iPad. Use the `https://` address (self-signed certificate, port 8443) for GPS.

Data comes from public FAA, NOAA, OurAirports, RainViewer, adsb.lol and Open-Meteo sources; no API keys are needed. NOTAMs are not included.

**Not for navigation.** This is uncertified software using public data that may be delayed, incomplete or wrong.

## Stratux traffic (in flight, no internet)

`public/stratux.html` is a single self-contained page that shows own-ship and ADS-B traffic from a Stratux receiver. It reads the Stratux's `ws://192.168.10.1/traffic` and `/situation` feeds, so it must be opened over plain `http` (browsers block that from an `https` page), ideally from a copy stored on the Stratux itself. Add `?demo=1` to preview it with simulated traffic. Rebuild it with `node scripts/build-stratux.js` after editing `scripts/stratux.src.html`.
