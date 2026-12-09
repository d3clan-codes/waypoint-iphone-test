'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const state = {
    map: null,
    mapReady: false,
    darkMap: false,
    current: null,
    accuracy: null,
    gpsStatus: 'idle',
    gpsError: null,
    gpsLastSuccessAt: 0,
    gpsLastErrorAt: 0,
    speedMph: null,
    watchId: null,
    gpsMarker: null,
    destinationMarker: null,
    destination: null,
    route: null,
    routeCoords: [],
    maneuvers: [],
    nextManeuver: 0,
    voiceEnabled: false,
    lastRerouteAt: 0,
    lastWeather: null,
    lastWeatherAttemptAt: 0,
    deferredInstall: null,
    searchResults: [],
    toastTimer: null,
    navActive: false
  };

  const ROUTING_URL = 'https://valhalla1.openstreetmap.de/route';
  const GEOCODER_URL = 'https://photon.komoot.io/api/';
  const WEATHER_URL = 'https://api.open-meteo.com/v1/forecast';
  const MAP_STYLES = {
    light: 'https://tiles.openfreemap.org/styles/bright',
    dark: 'https://tiles.openfreemap.org/styles/fiord'
  };

  function toast(message, duration = 3200) {
    const el = $('toast');
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.classList.remove('show'), duration);
  }

  function setMessage(message) { $('routeMessage').textContent = message; }

  function updateConnection(text, good = true) {
    $('connectionText').textContent = text;
    const dot = document.querySelector('.connection-pill i');
    dot.style.background = good ? 'var(--good)' : 'var(--danger)';
  }

  function safeText(value) { return String(value ?? '').replace(/[<>]/g, ''); }

  function formatPlace(properties = {}) {
    const name = properties.name || [properties.housenumber, properties.street].filter(Boolean).join(' ') || properties.street || properties.locality || properties.city || 'Unnamed place';
    const locality = [properties.district, properties.city, properties.state].filter(Boolean).join(', ');
    return { name, address: locality || properties.country || properties.street || 'Address details unavailable' };
  }

  async function geocode(query, around = state.current) {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const params = new URLSearchParams({ q: trimmed, limit: '7', lang: 'en' });
    if (around) {
      params.set('lat', String(around.lat));
      params.set('lon', String(around.lon));
    }
    const response = await fetch(`${GEOCODER_URL}?${params.toString()}`, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Place search returned ${response.status}`);
    const payload = await response.json();
    return (payload.features || []).map((feature) => {
      const [lon, lat] = feature.geometry.coordinates;
      return { lat, lon, properties: feature.properties || {}, ...formatPlace(feature.properties || {}) };
    }).filter(item => Number.isFinite(item.lat) && Number.isFinite(item.lon));
  }

  function hideSuggestions() { $('searchSuggestions').hidden = true; }

  let searchTimer;
  $('destinationSearch').addEventListener('input', (event) => {
    const query = event.target.value.trim();
    $('clearSearch').hidden = !query;
    clearTimeout(searchTimer);
    if (query.length < 2) { hideSuggestions(); return; }
    searchTimer = setTimeout(async () => {
      try {
        const results = await geocode(query);
        state.searchResults = results;
        renderSuggestions(results);
      } catch (error) {
        hideSuggestions();
        console.warn('Search failed:', error);
      }
    }, 330);
  });

  function renderSuggestions(results) {
    const box = $('searchSuggestions');
    box.replaceChildren();
    if (!results.length) {
      const empty = document.createElement('div');
      empty.className = 'suggestion';
      empty.textContent = 'No matching places found';
      box.append(empty);
      box.hidden = false;
      return;
    }
    results.forEach((result, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'suggestion';
      const strong = document.createElement('strong');
      const small = document.createElement('small');
      strong.textContent = result.name;
      small.textContent = result.address;
      button.append(strong, small);
      button.addEventListener('click', () => selectDestination(result));
      box.append(button);
    });
    box.hidden = false;
  }

  function selectDestination(result) {
    state.destination = result;
    $('destinationSearch').value = result.name;
    $('destinationField').value = result.name;
    $('clearSearch').hidden = false;
    hideSuggestions();
    if (state.mapReady) {
      if (state.destinationMarker) state.destinationMarker.remove();
      const el = document.createElement('div');
      el.className = 'destination-pin';
      el.setAttribute('aria-label', 'Destination');
      state.destinationMarker = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([result.lon, result.lat]).addTo(state.map);
      state.map.flyTo({ center: [result.lon, result.lat], zoom: 14, duration: 850 });
    }
    setMessage(`Destination selected: ${result.name}. Get directions when ready.`);
  }

  $('clearSearch').addEventListener('click', () => {
    $('destinationSearch').value = '';
    $('clearSearch').hidden = true;
    hideSuggestions();
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.map-search-wrap')) hideSuggestions();
  });

  function initializeMap() {
    if (!window.maplibregl) {
      toast('The map library did not load. Check your internet connection and refresh.');
      updateConnection('Map library unavailable', false);
      return;
    }
    state.map = new maplibregl.Map({
      container: 'map',
      style: MAP_STYLES.light,
      center: [-98.5, 39.5],
      zoom: 3.4,
      attributionControl: true,
      cooperativeGestures: true,
      pitchWithRotate: true,
      dragRotate: true
    });
    state.map.addControl(new maplibregl.NavigationControl({ showCompass: false, visualizePitch: true }), 'bottom-right');
    state.map.on('load', () => {
      state.mapReady = true;
      addRouteLayer();
      if (state.current) renderGpsMarker(true);
      updateConnection('Map ready', true);
    });
    state.map.on('error', (event) => {
      if (event?.error) console.warn('Map error:', event.error.message || event.error);
    });
  }

  function addRouteLayer() {
    if (!state.map || !state.mapReady) return;
    if (!state.map.getSource('waypoint-route')) {
      state.map.addSource('waypoint-route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      state.map.addLayer({
        id: 'waypoint-route-outline', type: 'line', source: 'waypoint-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': 10, 'line-opacity': 0.82 }
      });
      state.map.addLayer({
        id: 'waypoint-route-line', type: 'line', source: 'waypoint-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#247cff', 'line-width': 6, 'line-opacity': 0.98 }
      });
    }
  }

  function setRouteOnMap(coords) {
    if (!state.mapReady) return;
    addRouteLayer();
    const source = state.map.getSource('waypoint-route');
    if (source) {
      source.setData({
        type: 'Feature',
        properties: {},
        geometry: { type: 'LineString', coordinates: coords }
      });
    }
    if (coords.length > 1) {
      const bounds = coords.reduce((b, point) => b.extend(point), new maplibregl.LngLatBounds(coords[0], coords[0]));
      state.map.fitBounds(bounds, { padding: { top: 95, bottom: 95, left: 70, right: 70 }, maxZoom: 15, duration: 800 });
    }
  }

  function clearRoute() {
    state.route = null;
    state.routeCoords = [];
    state.maneuvers = [];
    state.nextManeuver = 0;
    state.navActive = false;
    state.voiceEnabled = false;
    if (state.mapReady && state.map.getSource('waypoint-route')) {
      state.map.getSource('waypoint-route').setData({ type: 'FeatureCollection', features: [] });
    }
    $('maneuverBanner').hidden = true;
  }

  function stopGPSWatch() {
    if (state.watchId !== null && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(state.watchId);
    }
    state.watchId = null;
  }

  function startGPS() {
    if (!('geolocation' in navigator)) {
      toast('This browser does not provide location services. Open Waypoint in Safari on your iPhone.');
      setMessage('Location services are not available in this browser.');
      return;
    }
    if (!window.isSecureContext) {
      toast('Location requires the secure HTTPS Waypoint website.');
      setMessage('Open the https:// Waypoint link in Safari to use GPS.');
      return;
    }
    if (state.watchId !== null && state.gpsStatus === 'active') {
      if (state.current && state.mapReady) {
        state.map.flyTo({ center: [state.current.lon, state.current.lat], zoom: 16, duration: 650 });
      }
      toast('Your live location is already on.');
      return;
    }

    // A failed watch must not block the user from trying again.
    if (state.watchId !== null) stopGPSWatch();
    state.gpsStatus = 'requesting';
    state.gpsError = null;
    $('gpsStatus').classList.remove('active');
    $('gpsStatus').innerHTML = '<span class="status-dot"></span> Requesting GPS…';
    $('speedValue').textContent = '—';
    $('speedSummary').textContent = 'Waiting for GPS signal';
    setMessage('Waiting for your iPhone to provide a GPS location. Keep Waypoint open and allow location access.');
    updateConnection('Waiting for GPS', true);

    try {
      // watchPosition provides the first fix and continues updating as the user moves.
      // Starting it directly from the button tap preserves iOS Safari's permission flow.
      state.watchId = navigator.geolocation.watchPosition(
        onPosition,
        onLocationError,
        { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 }
      );
    } catch (error) {
      console.warn('Could not start GPS watch:', error);
      state.gpsStatus = 'error';
      setMessage('Waypoint could not start location tracking. Check Safari location permission and try again.');
      toast('Could not start GPS. Check your iPhone location settings.', 5500);
      updateConnection('GPS unavailable', false);
    }
  }

  function renderGpsMarker(shouldCenter = false) {
    if (!state.mapReady || !state.current || !window.maplibregl) return;
    const point = [state.current.lon, state.current.lat];
    if (!state.gpsMarker) {
      const element = document.createElement('div');
      element.className = 'user-location-marker';
      element.innerHTML = '<span></span>';
      state.gpsMarker = new maplibregl.Marker({ element, anchor: 'center' }).setLngLat(point).addTo(state.map);
    } else {
      state.gpsMarker.setLngLat(point);
    }
    if (shouldCenter) state.map.flyTo({ center: point, zoom: 15, duration: 950 });
  }

  function onPosition(position) {
    const coords = position.coords;
    const previous = state.current;
    state.current = { lat: coords.latitude, lon: coords.longitude, timestamp: position.timestamp };
    state.accuracy = Number.isFinite(coords.accuracy) ? coords.accuracy : null;
    state.gpsLastSuccessAt = Date.now();
    state.gpsStatus = 'active';
    state.gpsError = null;
    state.speedMph = Number.isFinite(coords.speed) && coords.speed >= 0 ? coords.speed * 2.236936 : null;

    const accuracyText = state.accuracy === null ? '' : ` · ±${Math.round(state.accuracy)} m`;
    $('gpsStatus').classList.add('active');
    $('gpsStatus').innerHTML = `<span class="status-dot"></span> GPS active${accuracyText}`;
    $('speedValue').textContent = state.speedMph === null ? '—' : String(Math.round(state.speedMph));
    $('speedSummary').textContent = state.speedMph === null ? 'Speed not supplied by this iPhone' : 'From device location sensor';
    if (/^my location$/i.test($('originField').value.trim())) {
      $('originField').value = 'My location';
    }

    // Also handles the case where GPS returns before the map finishes loading.
    renderGpsMarker(!previous);
    if ((!state.lastWeather || Date.now() - state.lastWeather > 12 * 60 * 1000) && Date.now() - state.lastWeatherAttemptAt > 12 * 60 * 1000) loadWeather(false);
    if (state.navActive && previous) updateNavigationProgress();
    updateConnection('GPS connected', true);
    setMessage(`Your location is available${state.accuracy === null ? '' : ` (accuracy about ${Math.round(state.accuracy)} m)`}.`);
  }

  function onLocationError(error) {
    // Ignore a late timeout/unavailable callback if another GPS callback just succeeded.
    if (state.gpsLastSuccessAt && Date.now() - state.gpsLastSuccessAt < 20000 && error.code !== 1) {
      console.warn('Ignoring stale GPS error after a successful location fix:', error);
      return;
    }

    let message = 'Waypoint could not get your location. Check that Location Services are enabled, then try again.';
    if (error.code === 1) {
      message = 'Location access is blocked. Open Waypoint in Safari, tap the Page Menu beside the address bar → Website Settings → Location → Allow. Also check iPhone Settings → Apps → Safari → Location. Then reload and tap the location button again.';
      stopGPSWatch();
      state.gpsStatus = 'denied';
    } else if (error.code === 2) {
      message = 'Your iPhone cannot get a location fix right now. Try again outdoors with a clear view of the sky.';
      state.gpsStatus = 'error';
    } else if (error.code === 3) {
      message = 'GPS is taking too long. Keep Waypoint open, check that Location Services are on, and tap the location button to retry.';
      state.gpsStatus = 'error';
    } else {
      state.gpsStatus = 'error';
    }
    state.gpsError = error.code || 'unknown';
    $('gpsStatus').classList.remove('active');
    $('gpsStatus').innerHTML = '<span class="status-dot"></span> GPS needs attention';
    $('speedValue').textContent = '—';
    $('speedSummary').textContent = 'Location has not been received';
    setMessage(message);
    updateConnection('GPS unavailable', false);

    // Avoid repeated alerts if iOS reports the same watch error several times.
    if (Date.now() - state.gpsLastErrorAt > 10000) {
      toast(message, 6500);
      state.gpsLastErrorAt = Date.now();
    }
    console.warn('Waypoint GPS error:', error.code, error.message);
  }

  function haversineMeters(a, b) {
    const rad = (value) => value * Math.PI / 180;
    const dLat = rad(b.lat - a.lat);
    const dLon = rad(b.lon - a.lon);
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  }

  function decodePolyline(encoded, precision = 6) {
    let index = 0, lat = 0, lon = 0;
    const coordinates = [];
    const factor = 10 ** precision;
    while (index < encoded.length) {
      let result = 0, shift = 0, byte;
      do { byte = encoded.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20 && index < encoded.length);
      const deltaLat = (result & 1) ? ~(result >> 1) : (result >> 1);
      lat += deltaLat;
      result = 0; shift = 0;
      do { byte = encoded.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20 && index < encoded.length);
      const deltaLon = (result & 1) ? ~(result >> 1) : (result >> 1);
      lon += deltaLon;
      coordinates.push([lon / factor, lat / factor]);
    }
    return coordinates;
  }

  function formatDuration(seconds) {
    const minutes = Math.max(1, Math.round(seconds / 60));
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    const remaining = minutes % 60;
    return remaining ? `${hours} hr ${remaining} min` : `${hours} hr`;
  }

  function formatDistance(miles) {
    if (miles < 0.1) return `${Math.round(miles * 5280)} ft`;
    return `${miles.toFixed(miles < 10 ? 1 : 0)} mi`;
  }

  async function getRoute() {
    if (!state.destination) {
      const typed = $('destinationField').value.trim() || $('destinationSearch').value.trim();
      if (!typed) { toast('Enter a destination first.'); return; }
      try {
        setMessage('Looking up your destination…');
        const results = await geocode(typed);
        if (!results.length) throw new Error('No matching destination was found.');
        selectDestination(results[0]);
      } catch (error) { toast(error.message || 'Could not find that destination.'); return; }
    }

    const manualOrigin = $('originField').value.trim();
    let origin = null;
    if (manualOrigin && !/^my location$/i.test(manualOrigin)) {
      // Manual start points are a real fallback; they do not depend on GPS permission.
      setMessage('Looking up the starting point…');
      try {
        const originResults = await geocode(manualOrigin);
        if (!originResults.length) throw new Error('Could not find that starting point. Try a fuller address.');
        origin = { lat: originResults[0].lat, lon: originResults[0].lon };
      } catch (error) { toast(error.message); setMessage(error.message); return; }
    } else {
      if (!state.current) {
        setMessage('Requesting your GPS location…');
        startGPS();
        toast('Allow location access. When your GPS status says active, tap Get directions again.');
        return;
      }
      origin = state.current;
    }

    const destination = state.destination;
    if (haversineMeters(origin, { lat: destination.lat, lon: destination.lon }) < 30) {
      toast('Your destination is already very close to the starting point.');
      return;
    }
    $('routeButton').disabled = true;
    $('routeButton').textContent = 'Calculating route…';
    setMessage('Calculating a road route…');
    try {
      const payload = {
        locations: [
          { lat: origin.lat, lon: origin.lon },
          { lat: destination.lat, lon: destination.lon }
        ],
        costing: 'auto',
        units: 'miles',
        language: 'en-US',
        directions_options: { units: 'miles', language: 'en-US' }
      };
      const url = `${ROUTING_URL}?json=${encodeURIComponent(JSON.stringify(payload))}`;
      const response = await fetch(url, { headers: { Accept: 'application/json', 'X-Client-Id': 'waypoint-prototype' } });
      if (!response.ok) throw new Error(`Routing service returned ${response.status}. Try again in a moment.`);
      const data = await response.json();
      const trip = data.trip;
      const leg = trip?.legs?.[0];
      if (!leg?.shape) throw new Error(data.error || 'The routing service did not return a route.');
      const coords = decodePolyline(leg.shape, 6);
      if (coords.length < 2) throw new Error('The route geometry was incomplete.');
      state.route = { trip, leg, origin, destination };
      state.routeCoords = coords;
      state.maneuvers = Array.isArray(leg.maneuvers) ? leg.maneuvers : [];
      state.nextManeuver = 0;
      state.navActive = true;
      state.lastRerouteAt = Date.now();
      setRouteOnMap(coords);
      $('maneuverBanner').hidden = state.maneuvers.length === 0;
      renderManeuver();
      renderRouteDetails();
      $('routeDetails').dataset.loaded = 'true';
      $('routeSheet').hidden = false;
      setMessage(`Route ready to ${destination.name}. Review the route before travelling.`);
      toast('Road route calculated. This is an early test build; verify directions before use.');
    } catch (error) {
      console.error('Route error:', error);
      setMessage(error.message || 'Could not calculate a route.');
      toast(error.message || 'Could not calculate a route. Check your connection.', 5000);
    } finally {
      $('routeButton').disabled = false;
      $('routeButton').innerHTML = '<span>↗</span> Get directions';
    }
  }

  function renderRouteDetails() {
    if (!state.route) return;
    const summary = state.route.trip.summary || {};
    const distance = summary.length || state.route.leg.summary?.length || 0;
    const duration = summary.time || state.route.leg.summary?.time || 0;
    const root = $('routeDetails');
    root.replaceChildren();
    const stats = document.createElement('div');
    stats.className = 'route-summary';
    [ ['DISTANCE', formatDistance(distance)], ['EST. TIME', formatDuration(duration)], ['STEPS', String(state.maneuvers.length)] ].forEach(([label, value]) => {
      const card = document.createElement('div'); card.className = 'route-stat';
      const small = document.createElement('small'); small.textContent = label;
      const strong = document.createElement('strong'); strong.textContent = value;
      card.append(small, strong); stats.append(card);
    });
    const voice = document.createElement('button');
    voice.className = 'secondary-button'; voice.style.width = '100%'; voice.style.height = '40px'; voice.style.fontSize = '12px';
    voice.textContent = state.voiceEnabled ? '🔊 Voice guidance: ON' : '🔈 Turn on voice guidance';
    voice.addEventListener('click', () => {
      state.voiceEnabled = !state.voiceEnabled;
      voice.textContent = state.voiceEnabled ? '🔊 Voice guidance: ON' : '🔈 Turn on voice guidance';
      if (state.voiceEnabled) speakCurrentManeuver();
    });
    const heading = document.createElement('p'); heading.className = 'field-label'; heading.style.marginTop = '17px'; heading.textContent = 'TURN-BY-TURN STEPS';
    const list = document.createElement('ol'); list.className = 'step-list';
    state.maneuvers.forEach((maneuver, index) => {
      const item = document.createElement('li');
      const icon = document.createElement('span'); icon.textContent = maneuverIcon(maneuver.type);
      const text = document.createElement('div');
      const instruction = document.createElement('b'); instruction.textContent = maneuver.instruction || `Continue on route (${index + 1})`;
      const meta = document.createElement('div'); meta.style.color = 'var(--muted)'; meta.style.marginTop = '3px';
      meta.textContent = Number.isFinite(maneuver.length) ? formatDistance(maneuver.length) : '';
      text.append(instruction, meta); item.append(icon, text); list.append(item);
    });
    const note = document.createElement('p'); note.className = 'fine-print';
    note.textContent = 'Route calculations use a public demonstration service in this prototype. They are not guaranteed for real-world navigation.';
    root.append(stats, voice, heading, list, note);
  }

  function maneuverIcon(type) {
    const map = { 1: '↑', 2: '↗', 3: '→', 4: '↘', 5: '↓', 6: '↙', 7: '←', 8: '↖', 9: '⤴', 10: '⤵', 11: '◎', 12: '↗', 13: '↙', 14: '↗', 15: '↙', 16: '↶', 17: '↷', 18: '↶', 19: '↷', 20: '↑', 21: '↗', 22: '↘', 23: '↙', 24: '↖', 25: '↑', 26: '↑' };
    return map[type] || '↑';
  }

  function renderManeuver() {
    if (!state.maneuvers.length) return;
    const maneuver = state.maneuvers[Math.min(state.nextManeuver, state.maneuvers.length - 1)];
    $('maneuverIcon').textContent = maneuverIcon(maneuver.type);
    $('maneuverText').textContent = maneuver.instruction || 'Continue on route';
    $('maneuverDistance').textContent = Number.isFinite(maneuver.length) ? `Step distance: ${formatDistance(maneuver.length)}` : '';
  }

  function speakCurrentManeuver() {
    if (!state.voiceEnabled || !('speechSynthesis' in window) || !state.maneuvers.length) return;
    const instruction = state.maneuvers[Math.min(state.nextManeuver, state.maneuvers.length - 1)]?.instruction;
    if (!instruction) return;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(instruction));
  }

  function updateNavigationProgress() {
    if (!state.navActive || !state.current || !state.routeCoords.length) return;
    const next = state.maneuvers[state.nextManeuver];
    if (next && Number.isInteger(next.end_shape_index)) {
      const point = state.routeCoords[Math.min(next.end_shape_index, state.routeCoords.length - 1)];
      if (point) {
        const distance = haversineMeters(state.current, { lon: point[0], lat: point[1] });
        if (distance < 75 && state.nextManeuver < state.maneuvers.length - 1) {
          state.nextManeuver += 1;
          renderManeuver();
          speakCurrentManeuver();
        }
      }
    }
    // Rerouting is deliberately manual in this prototype: GPS jitter should not trigger surprise requests.
  }

  function endNavigation() {
    state.navActive = false;
    state.voiceEnabled = false;
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    $('maneuverBanner').hidden = true;
    $('routeSheet').hidden = true;
    setMessage('Navigation preview ended. Your last destination is still selected.');
  }

  function loadWeather(showSheet = false) {
    if (!state.current) {
      if (showSheet) toast('Allow location first to get local weather.');
      return;
    }
    state.lastWeatherAttemptAt = Date.now();
    const params = new URLSearchParams({
      latitude: state.current.lat,
      longitude: state.current.lon,
      current: 'temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
      temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', timezone: 'auto', forecast_days: '7'
    });
    fetch(`${WEATHER_URL}?${params.toString()}`, { headers: { Accept: 'application/json' } })
      .then(response => { if (!response.ok) throw new Error('Weather service unavailable'); return response.json(); })
      .then(data => {
        state.lastWeather = Date.now();
        renderWeather(data, showSheet);
      })
      .catch(error => { console.warn(error); if (showSheet) toast('Could not load weather right now.'); });
  }

  function weatherInfo(code) {
    if (code === 0) return ['☀️', 'Clear'];
    if ([1, 2].includes(code)) return ['🌤️', 'Mostly clear'];
    if (code === 3) return ['☁️', 'Cloudy'];
    if ([45, 48].includes(code)) return ['🌫️', 'Fog'];
    if ([51, 53, 55, 56, 57].includes(code)) return ['🌦️', 'Drizzle'];
    if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return ['🌧️', 'Rain'];
    if ([71, 73, 75, 77, 85, 86].includes(code)) return ['❄️', 'Snow'];
    if ([95, 96, 99].includes(code)) return ['⛈️', 'Thunderstorm'];
    return ['🌡️', 'Current conditions'];
  }

  function renderWeather(data, showSheet) {
    const current = data.current || {};
    const [icon, label] = weatherInfo(current.weather_code);
    $('weatherIcon').textContent = icon;
    $('weatherTemp').textContent = `${Math.round(current.temperature_2m)}°`;
    $('weatherSummary').textContent = `${label} · Feels ${Math.round(current.apparent_temperature)}°`;
    const target = $('weatherDetail');
    target.replaceChildren();
    const main = document.createElement('div'); main.className = 'weather-big';
    const symbol = document.createElement('span'); symbol.className = 'symbol'; symbol.textContent = icon;
    const temp = document.createElement('div');
    const strong = document.createElement('strong'); strong.textContent = `${Math.round(current.temperature_2m)}°F`;
    const small = document.createElement('small'); small.textContent = `${label} · Feels like ${Math.round(current.apparent_temperature)}°F`;
    temp.append(strong, small); main.append(symbol, temp);
    const meta = document.createElement('p'); meta.className = 'sheet-description';
    meta.textContent = `Humidity ${Math.round(current.relative_humidity_2m)}% · Wind ${Math.round(current.wind_speed_10m)} mph · Precipitation ${Number(current.precipitation || 0).toFixed(1)} mm`;
    const forecast = document.createElement('div'); forecast.className = 'forecast-list';
    (data.daily?.time || []).forEach((day, index) => {
      const card = document.createElement('div'); card.className = 'forecast-day';
      const date = new Date(`${day}T12:00:00`);
      const name = document.createElement('small'); name.textContent = index === 0 ? 'Today' : date.toLocaleDateString(undefined, { weekday: 'short' });
      const [dayIcon] = weatherInfo(data.daily.weather_code[index]);
      const symbolNode = document.createElement('span'); symbolNode.textContent = dayIcon;
      const range = document.createElement('b'); range.textContent = `${Math.round(data.daily.temperature_2m_max[index])}°/${Math.round(data.daily.temperature_2m_min[index])}°`;
      const rain = document.createElement('small'); rain.textContent = `${data.daily.precipitation_probability_max[index] ?? 0}% rain`;
      card.append(name, symbolNode, range, rain); forecast.append(card);
    });
    target.append(main, meta, forecast);
    if (showSheet) $('weatherSheet').hidden = false;
  }

  async function discover(category) {
    if (!state.current) {
      toast('Tap the location button first to search nearby.');
      return;
    }
    const resultsBox = $('discoveryResults');
    resultsBox.hidden = false;
    resultsBox.textContent = `Searching nearby ${category}…`;
    try {
      const results = await geocode(category, state.current);
      resultsBox.replaceChildren();
      if (!results.length) { resultsBox.textContent = 'No nearby matches found.'; return; }
      results.slice(0, 5).forEach(result => {
        const button = document.createElement('button'); button.className = 'discovery-item';
        const strong = document.createElement('strong'); strong.textContent = result.name;
        const small = document.createElement('small');
        const miles = haversineMeters(state.current, result) / 1609.344;
        small.textContent = `${result.address} · about ${miles.toFixed(1)} mi away`;
        button.append(strong, small);
        button.addEventListener('click', () => selectDestination(result));
        resultsBox.append(button);
      });
      if (window.matchMedia('(max-width: 820px)').matches) document.querySelector('.side-panel').classList.add('expanded');
    } catch (error) {
      resultsBox.textContent = 'Nearby search is unavailable. Please try again.';
      console.warn(error);
    }
  }

  function getReports() {
    try { return JSON.parse(localStorage.getItem('waypoint-local-reports') || '[]'); }
    catch { return []; }
  }

  function saveReport(type) {
    const report = { type, timestamp: new Date().toISOString(), lat: state.current?.lat ?? null, lon: state.current?.lon ?? null };
    const reports = getReports();
    reports.unshift(report);
    localStorage.setItem('waypoint-local-reports', JSON.stringify(reports.slice(0, 40)));
    renderReports();
    $('reportsSheet').hidden = false;
    toast(`${type} report saved on this device only.`);
  }

  function renderReports() {
    const root = $('savedReports');
    root.replaceChildren();
    const reports = getReports();
    if (!reports.length) { root.textContent = 'No local reports yet.'; root.className = 'saved-reports fine-print'; return; }
    root.className = 'saved-reports';
    const heading = document.createElement('p'); heading.className = 'field-label'; heading.textContent = 'SAVED ON THIS DEVICE'; root.append(heading);
    reports.slice(0, 8).forEach(report => {
      const row = document.createElement('div'); row.className = 'saved-report';
      const date = new Date(report.timestamp).toLocaleString();
      row.textContent = `${report.type} · ${date}${report.lat === null ? '' : ' · location attached'}`;
      root.append(row);
    });
  }

  function appendChat(message, isUser = false) {
    const bubble = document.createElement('div'); bubble.className = `chat-bubble ${isUser ? 'user-bubble' : 'assistant-bubble'}`;
    bubble.textContent = message;
    $('chatLog').append(bubble);
    $('chatLog').scrollTop = $('chatLog').scrollHeight;
  }

  function assistantReply(prompt) {
    const text = prompt.toLowerCase().trim();
    const asksWeather = /\b(weather|forecast|rain|temperature|wind)\b/.test(text);
    const asksTime = /\b(time|clock)\b/.test(text);
    const asksLocation = /\b(where am i|my location|current location|where are we)\b/.test(text);
    const asksRoute = /\b(route|directions?|navigate|destination|how long|eta|arrival)\b/.test(text);
    const asksCafe = /\b(cafe|caf[eé]|coffee|coffee shop)\b/.test(text);
    const asksFood = /\b(food|restaurant|restaurants|eat|lunch|dinner|pizza|sushi|italian|burger)\b/.test(text);
    const asksMovies = /\b(movie|movies|cinema|theater|theatre)\b/.test(text);
    const asksSports = /\b(sport|sports|basketball|soccer|tennis|gym)\b/.test(text);
    const asksPark = /\b(park|parks|hiking|trail)\b/.test(text);
    const asksArcade = /\b(arcade|arcades|gaming)\b/.test(text);

    if (asksLocation) {
      if (!state.current) return 'I do not have your location yet. Tap the target-shaped location button on the map and allow location access. Keep Waypoint open until the GPS status changes to “GPS active.”';
      const accuracy = state.accuracy ? ` The reported accuracy is about ${Math.round(state.accuracy)} metres.` : '';
      return `Waypoint has your current coordinates: ${state.current.lat.toFixed(5)}, ${state.current.lon.toFixed(5)}.${accuracy} This is a GPS estimate, not a verified street address.`;
    }
    if (asksWeather) {
      if (!state.current) return 'To show weather for where you are, first tap the map’s location button and wait for “GPS active.” You can also set a starting location manually for route planning.';
      loadWeather(true);
      return 'I’m opening the current weather and seven-day forecast for your latest GPS position. The forecast panel will show temperature, wind, humidity, and rain chances.';
    }
    if (asksTime) return `Your iPhone’s local time is ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`;
    if (asksRoute) {
      if (state.route) {
        const summary = state.route.trip.summary || state.route.leg.summary || {};
        return `A road route is loaded for ${state.destination?.name || 'your selected destination'}. The route is about ${formatDistance(summary.length || 0)} and the estimate is ${formatDuration(summary.time || 0)}. These prototype directions are not guaranteed for real-world driving.`;
      }
      if (state.destination) return `Your selected destination is ${state.destination.name}. Tap “Get directions” to request a road route. If you do not want to share GPS, enter a starting address in the Starting Point field first.`;
      return 'First search for a destination. You can start from your GPS location or type a starting address manually, then tap “Get directions.”';
    }
    if (asksCafe || asksFood || asksMovies || asksSports || asksPark || asksArcade) {
      if (!state.current) return 'Nearby search needs your location. Tap the location button, allow access, and wait for “GPS active.” Then I can search around that position.';
      const category = asksCafe ? 'cafe' : asksFood ? 'restaurant' : asksMovies ? 'cinema' : asksSports ? 'sports centre' : asksPark ? 'park' : 'arcade';
      discover(category);
      const categoryName = category === 'sports centre' ? 'sports centres' : `${category}s`;
      return `I’ve started a nearby search for ${categoryName} around your latest GPS position. Look under “Explore Nearby” for the results, then tap a result to select it as your destination. Search results may be incomplete because they depend on OpenStreetMap place data.`;
    }
    if (/\b(hello|hi|hey)\b/.test(text)) return 'Hey! I can help with Waypoint’s built-in features: current location, weather, route planning, and nearby food, cafés, movies, sports, parks, or arcades. What are you trying to do?';
    if (/\b(help|what can you do|commands)\b/.test(text)) return 'I can check the device time, explain your GPS status, open local weather, start a nearby-place search, and help you prepare a route. Try “Where am I?”, “Find coffee nearby”, or “What is the weather?”.';

    return 'I’m sorry—that question is beyond this build. The current assistant is a small built-in command helper, not a connected generative AI model, so it cannot understand and answer general questions reliably yet. A real AI copilot needs a secure server connection to an AI service; its secret key must never be placed in this public website code.';
  }

  $('assistantForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const input = $('assistantInput');
    const message = input.value.trim();
    if (!message) return;
    appendChat(message, true);
    input.value = '';
    const reply = assistantReply(message);
    setTimeout(() => appendChat(reply), 180);
  });

  document.querySelectorAll('[data-assistant-prompt]').forEach((button) => {
    button.addEventListener('click', () => {
      $('assistantInput').value = button.dataset.assistantPrompt || '';
      $('assistantForm').requestSubmit();
    });
  });

  $('voiceButton').addEventListener('click', () => {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      $('voiceStatus').textContent = 'Voice input is not available in this browser. You can type instead.';
      toast('Voice input is not supported in this browser.');
      return;
    }
    const recognition = new Recognition();
    recognition.lang = navigator.language || 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    $('voiceStatus').textContent = 'Listening…';
    recognition.onresult = (event) => {
      const spoken = event.results?.[0]?.[0]?.transcript || '';
      $('assistantInput').value = spoken;
      $('voiceStatus').textContent = `Heard: ${spoken}`;
      $('assistantForm').requestSubmit();
    };
    recognition.onerror = () => { $('voiceStatus').textContent = 'Voice input could not start. Check microphone permission.'; };
    recognition.onend = () => { if ($('voiceStatus').textContent === 'Listening…') $('voiceStatus').textContent = 'Voice input ended.'; };
    try { recognition.start(); } catch { $('voiceStatus').textContent = 'Voice input is already active or unavailable.'; }
  });

  function openPanel(name) {
    const sheet = { weather: 'weatherSheet', reports: 'reportsSheet', assistant: 'assistantSheet' }[name];
    if (sheet) {
      if (name === 'weather') loadWeather(true);
      if (name === 'reports') { renderReports(); $(sheet).hidden = false; }
      if (name === 'assistant') $(sheet).hidden = false;
    }
  }

  $('locateButton').addEventListener('click', () => {
    if (state.current && state.mapReady) state.map.flyTo({ center: [state.current.lon, state.current.lat], zoom: 16, duration: 650 });
    startGPS();
  });
  $('routeButton').addEventListener('click', getRoute);
  $('endNavigationButton').addEventListener('click', endNavigation);
  $('weatherCard').addEventListener('click', () => openPanel('weather'));
  $('allReportsButton').addEventListener('click', () => openPanel('reports'));
  document.querySelectorAll('[data-category]').forEach(button => button.addEventListener('click', () => discover(button.dataset.category)));
  document.querySelectorAll('[data-report]').forEach(button => button.addEventListener('click', () => saveReport(button.dataset.report)));
  document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => { $(button.dataset.close).hidden = true; }));
  document.querySelectorAll('[data-panel]').forEach(button => button.addEventListener('click', () => {
    document.querySelectorAll('.mobile-nav-item').forEach(item => item.classList.toggle('active', item === button));
    openPanel(button.dataset.panel);
    if (button.dataset.panel === 'journey') document.querySelector('.side-panel').classList.toggle('expanded');
  }));

  $('tiltButton').addEventListener('click', () => {
    if (!state.mapReady) return;
    const pitch = state.map.getPitch() > 10 ? 0 : 48;
    state.map.easeTo({ pitch, duration: 500 });
  });
  $('zoomInButton').addEventListener('click', () => state.map?.zoomIn());
  $('zoomOutButton').addEventListener('click', () => state.map?.zoomOut());
  $('themeButton').addEventListener('click', () => {
    if (!state.mapReady) return;
    state.darkMap = !state.darkMap;
    $('themeButton').textContent = state.darkMap ? '☀' : '☾';
    state.map.setStyle(state.darkMap ? MAP_STYLES.dark : MAP_STYLES.light);
    state.map.once('style.load', () => {
      state.mapReady = true;
      addRouteLayer();
      if (state.routeCoords.length) setRouteOnMap(state.routeCoords);
    });
  });
  $('swapButton').addEventListener('click', () => {
    const origin = $('originField').value;
    const destination = $('destinationField').value;
    $('originField').value = destination || 'My location';
    $('destinationField').value = origin && !/^my location$/i.test(origin) ? origin : '';
    state.destination = null;
    clearRoute();
    setMessage('Starting point and destination swapped. Select a destination and calculate again.');
  });
  $('destinationField').addEventListener('change', () => {
    state.destination = null;
    $('destinationSearch').value = $('destinationField').value;
  });

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    state.deferredInstall = event;
    $('installButton').hidden = false;
  });
  $('installButton').addEventListener('click', async () => {
    if (!state.deferredInstall) { toast('On iPhone, use Safari Share → Add to Home Screen.'); return; }
    state.deferredInstall.prompt();
    await state.deferredInstall.userChoice;
    state.deferredInstall = null;
    $('installButton').hidden = true;
  });

  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(error => console.warn('Service worker registration failed:', error)));
  }

  initializeMap();
  renderReports();

  // MapLibre needs a resize notification after iOS viewport/orientation changes.
  window.addEventListener('resize', () => { if (state.mapReady) state.map.resize(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.current && state.mapReady) state.map.resize();
  });
})();
