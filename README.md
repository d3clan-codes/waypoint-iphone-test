# Waypoint — iPhone-first navigation prototype

**Brand direction:** The user-selected W Pin logo supplied in chat. The exact user-supplied W Pin artwork is used in the header and Home Screen icons, recolored with an aqua-to-electric-blue-to-lavender gradient. The visual palette keeps blue prominent and pairs it with aqua and lavender accents. Tagline: “Your World. Your Way.”

This is a web/PWA prototype built for testing on an iPhone in Safari. It is not a finished commercial navigation product and must not be used as the sole source of directions while travelling.

## Included in this build

- Responsive map interface using MapLibre GL JS 6.21.0.
- OpenFreeMap vector map styles (Liberty-derived light/Fiord dark) with MapLibre's map attribution control.
- Real browser geolocation using `getCurrentPosition()` and `watchPosition()` after the user taps the location button and grants permission.
- GPS marker updates while the page is active; GPS speed is shown only if the browser/device provides it.
- Photon address/place search.
- Road-route request and route geometry display using the Valhalla demo service.
- Maneuver list and optional browser speech synthesis.
- Current weather plus a seven-day forecast from Open-Meteo.
- Local discovery search, with no ratings/prices asserted.
- Local-only road report records (not shared with other users).
- A more useful built-in command helper with quick actions. It is still not a connected generative AI model.
- PWA manifest, service worker, and Home Screen icon assets.

## Known limitations — read before testing

1. **No background navigation.** A Safari web app may be suspended when it goes into the background. Real background location and reliable turn-by-turn navigation require a native iOS app using Core Location background capabilities, careful battery handling, and device testing.
2. **No guaranteed live traffic or verified speed limits.** This build does not include reliable traffic data, camera/police alerts, posted speed-limit data, lane guidance, or lane-level routing.
3. **The public Valhalla server is a demo.** It has fair-use limits. The maintainers ask developers publishing apps to end users to contact them via GitHub Discussions and include an identifying `X-Client-Id`. Replace this endpoint with a hosted/contracted service before public launch.
4. **Geocoding uses the public Photon endpoint.** Review its usage guidance and use a suitable hosted instance/provider before launch at scale.
5. **Weather is provided by Open-Meteo.** Review its current terms/attribution and usage rules before commercial/public release.
6. **Reports are private to this device.** They are not shared with a community backend.
7. **The assistant is rule-based.** No general-purpose AI model is connected. Never put a private AI API key in browser JavaScript.
8. **Search results are not ratings.** Photon/OSM-derived results do not automatically include trustworthy ratings, opening hours, or prices.
9. The map, geocoder, routing and weather all require an internet connection. The service worker only caches the app shell; the cache version was bumped in this update so the new GPS, styles, and input fixes replace the earlier cached build.
10. GPS requires HTTPS and explicit permission. On iPhone, open the published address in Safari, tap the target-shaped location button, and choose Allow. Keep the page open during this prototype test. If you previously chose Don’t Allow, change the site permission in iPhone Settings / Safari website permissions and reload.
11. If the browser reports a location timeout, try again outdoors. If it says permission denied, check iPhone Settings → Privacy & Security → Location Services and Safari website permission. The app now clears a denied GPS watch so you can retry after changing settings.
12. On iPhone, the app now uses 16px text inputs to prevent Safari’s automatic page zoom when you tap a text field.

## Test on iPhone

1. Upload the **contents** of this folder to a GitHub repository (the `index.html` file must be at the repository root).
2. For a free GitHub account, GitHub Pages is available from a public repository. Keep in mind that a public repository means the source code is public. Do not upload passwords, private credentials, or API keys.
3. In the repository, open **Settings → Pages**.
4. Under **Build and deployment**, select **Deploy from a branch**, choose `main`, choose `/(root)`, and save.
5. Wait for GitHub Pages to publish the HTTPS address.
6. Open the HTTPS address in Safari on the iPhone.
7. Tap the location button (the target-shaped button on the map), then allow location. For a first test, stay stationary or walk in a safe place; do not use this prototype for driving.
8. To add it to the Home Screen, use Safari's Share menu → **Add to Home Screen**.

The public website is visible to anyone with the link. If you need private testing, use an appropriate private hosting plan instead of a public GitHub Pages repository.

## Local development

You can run this as a static site from a local web server. Opening the HTML file directly with `file://` is not a valid GPS test. Use HTTPS hosting or `localhost`.

## Attribution and provider notes

- Map renderer: [MapLibre GL JS](https://maplibre.org/).
- Map tiles/styles: [OpenFreeMap](https://openfreemap.org/), map data from [OpenStreetMap](https://www.openstreetmap.org/copyright). MapLibre displays the source attribution.
- Routing engine: [Valhalla](https://valhalla.github.io/).
- Geocoding: [Photon](https://photon.komoot.io/).
- Weather: [Open-Meteo](https://open-meteo.com/).

The external services are independently operated and may change availability, policies, endpoints, or terms. Confirm current requirements before public/commercial use.
