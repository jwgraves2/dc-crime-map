# DC Crime Explorer

[Open the public app](https://dc-crime-explorer.wiltongraves.workers.dev)

A public, mobile-first address and commute research tool for Washington, DC. It runs on SolidJS, TypeScript, and MapLibre, with a Cloudflare Worker serving the static frontend and provider integrations. Saved properties, destinations, rent, listing URLs, and notes live in browser storage.

## Data and calculations

- [MPD incident layers](https://maps2.dcgis.dc.gov/dcgis/rest/services/FEEDS/MPD/FeatureServer) are published annually from 2008 onward. The app discovers year-to-layer mappings from the official feed. It requests WGS84 coordinates and advances through ordered Object IDs until the service returns a confirmed empty page. A failed year or page makes the study incomplete and the app displays an error. Data responses are cached for ten minutes at the Cloudflare edge where supported. The app displays when the source pages were retrieved. The [official current-year dataset](https://catalog.data.gov/dataset/crime-incidents-in-2026) describes the automated feed and shows its own update timestamp.
- MPD's dataset covers a subset of reported incidents with approximate block locations. A record with unusable geometry cannot be assigned to a search radius or corridor. Public index classifications follow [MPD’s published groups](https://mpdc.dc.gov/page/district-crime-data-glance). Unknown offenses remain in the Other group. Results show historical reported counts and do not predict safety.
- Report date and start of occurrence use separate fields. Dates, day-of-week and hours use America/New_York. Records without an occurrence start are omitted in occurrence mode. Occurrence queries include later report-year layers through the present. The latest months and occurrence dates may change as the District receives and revises reports.
- [DC Master Address Repository](https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_APPS/DCGIS_MAR/GeocodeServer) handles address suggestions and geocoding. [DC GIS Metro stations](https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Transportation_Rail_Bus_WebMercator/MapServer/51) provide station points. A map pin is also available.
- Explore can show and select 51 [DC Health planning neighborhoods](https://catalog.data.gov/dataset/dc-health-planning-neighborhoods) and 13 [business and community improvement districts](https://catalog.data.gov/dataset/business-improvement-districts-75fcd). The bundled December 9, 2026 snapshot uses original polygon shapes exported in WGS84 at six decimal places, with readable labels and stable IDs. Both sources are licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). District designations can overlap and may differ from colloquial neighborhood boundaries. Selecting an area replaces the radius with the chosen polygon and can be shared without including a private address.
- Radius and straight-line measurements use spherical great-circle distances. Corridor membership uses point-to-segment distance in a local metric approximation, with the requested buffer measured on either side. The same published record appears once per study, even when it lies near multiple segments. Different reported offenses on the same complaint can count separately. Shared dates and offense filters are applied to each property and alternative. Counts cover DC MPD records for the Washington, DC portion of a route or boundary.
- Filter links omit coordinates unless explicitly included. Selected comparison CSVs include the chosen properties' names and addresses and only include destination details when requested. Saved-place exports include notes only if separately selected. Provider requests necessarily reveal query text or coordinates as applicable. The routing quota object stores timing and counters only.

## Routing and estimated operating cost

| Service | Use | Estimated cost and limits |
| --- | --- | --- |
| [Cloudflare Workers](https://developers.cloudflare.com/workers/platform/pricing/), [Static Assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/), [SQLite Durable Object](https://developers.cloudflare.com/durable-objects/platform/pricing/) | App, API cache, shared routing quotas | $0 at expected personal usage on Workers Free. Free Workers allow 100,000 dynamic requests daily, static assets are free, and the routing counter fits in the included Durable Object allowance. Existing account plan charges are separate. |
| [Open Data DC](https://opendata.dc.gov/) and [OpenFreeMap](https://openfreemap.org/) | Incidents, DC address lookup, station points, OpenStreetMap basemap | $0, public data and public tiles. |
| [FOSSGIS OSRM](https://routing.openstreetmap.de/about.html) | Walking, cycling, standard driving, and alternatives where returned | $0, light-use community service. App limits to 100 calls per UTC day, 12 per minute and spaces requests at least 1.05 seconds apart. |
| [Transitous](https://transitous.org/api/) | Scheduled Metro and bus itineraries with journey geometry from available WMATA feeds | $0 for this MIT-licensed personal app. App limits to 150 calls per UTC day and 10 per minute. A missing transit-leg distance is estimated from available geometry. Incomplete geometry disables corridor analysis for that itinerary. |
| [openrouteservice Standard](https://openrouteservice.org/plans/) | Optional walking, cycling and driving alternatives and destination-based 10–60 minute travel-time boundaries | $0 with an optional free account key. Provider allowances are 2,000 directions and 500 isochrones daily. App caps are 1,400 and 350, with lower per-minute limits. |
| [TomTom Routing](https://docs.tomtom.com/pricing) | Optional traffic-aware driving | $0 within the Freemium allowance with a compatible key. App cap is 25 calls/day and six/minute. Provider blocks calls when the free monthly allowance runs out. |

The base deployment can run at an estimated **$0/month**. Community services are best effort. The app applies per-client rate limits and global routing limits. Transitous uses the app's public issue tracker as its contact and credits its data providers. FOSSGIS credits OpenStreetMap and links to map corrections.

Mapbox Directions, Matrix, and Isochrone had free allowances listed on its [pricing page](https://www.mapbox.com/pricing), and the [Mapbox isochrone terms](https://docs.mapbox.com/api/navigation/isochrone/) require display on a Mapbox map. [Google Routes transit](https://developers.google.com/maps/documentation/routes/transit-route) supports departures and arrivals, while its [display policy](https://developers.google.com/maps/documentation/routes/policies) limits mapped results to Google Maps. The selected stack can use a single MapLibre map for commute lines and overlays. openrouteservice documents [CC BY 4.0 API results](https://openrouteservice.org/terms-of-service/). TomTom's [routing documentation](https://docs.tomtom.com/routing-api/documentation/tomtom-orbis-maps/v3/product-information/introduction) permits plotting geometry on other suppliers' map tiles.

### Enabling optional modes

Add `ORS_KEY` as a Cloudflare Worker secret to enable inbound boundaries. The app requests a destination-based polygon, an estimate derived from the road or path network. Mapped boundary results cover DC crime data even when the route or polygon extends into another jurisdiction. Add `TOMTOM_KEY` to enable traffic-aware driving. Use the respective providers' free plans to prevent overage charges. These settings are discovered through the service-status endpoint. Keys belong in Worker secrets and are never bundled in the frontend.

## Run, test and deploy

Requires Node 22.12 or later. The test suite uses Node's built-in TypeScript stripping, so use Node 22.18 or later when running tests.

```sh
npm ci
npm run check
npm test
npm run build
npm run preview
```

In another terminal, install the test browsers with `npx playwright install chromium webkit` and run `npm run test:e2e`. The suite uses public addresses and live providers. To target a deployed instance, set `EXPLORER_URL` to its base URL. The browser flows cover desktop Chromium and iPhone-sized WebKit. The native tests cover distance, buffers, date filtering, duplicate normalization and routing response parsing.

Use `npm run deploy` after Cloudflare authentication. The first deployment creates the SQLite-backed routing quota object. The repository contains no API keys or saved user addresses. In the public deployment, the browser suite checks the core experience. The boundary-specific test runs only when a boundary provider is connected. The default example is the public Wilson Building address.
