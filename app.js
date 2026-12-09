'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const state = {
    map: null,
    mapReady: false,
    darkMap: false,
    current: null,
    accuracy: null,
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

  function startGPS() {
    if (!('geolocation' in navigator)) {
      toast('This browser does not provide location services. Try Safari on your iPhone.');
      return;
    }
    if (!window.isSecureContext) {
      toast('GPS requires a secure HTTPS website. Open the published HTTPS link.');
      return;
    }
    if (state.watchId !== null) {
      toast('Live location is already on.');
      return;
    }
    $('gpsStatus').innerHTML = '<span class="status-dot"></span> Requesting location…';
    navigator.geolocation.getCurrentPosition(onPosition, onLocationError, {
      enableHighAccuracy: true, timeout: 18000, maximumAge: 2000
    });
    state.watchId = navigator.geolocation.watchPosition(onPosition, onLocationError, {
      enableHighAccuracy: true, timeout: 20000, maximumAge: 1500
    });
  }

  function onPosition(position) {
    const coords = position.coords;
    const previous = state.current;
    state.current = { lat: coords.latitude, lon: coords.longitude, timestamp: position.timestamp };
    state.accuracy = coords.accuracy;
    state.speedMph = Number.isFinite(coords.speed) && coords.speed >= 0 ? coords.speed * 2.236936 : null;
    $('gpsStatus').classList.add('active');
    $('gpsStatus').innerHTML = `<span class="status-dot"></span> GPS active · ±${Math.round(coords.accuracy)} m`;
    $('speedValue').textContent = state.speedMph === null ? '—' : String(Math.round(state.speedMph));
    $('speedSummary').textContent = state.speedMph === null ? 'Speed not provided by GPS' : 'From device location sensor';
    if (state.mapReady) {
      if (!state.gpsMarker) {
        const element = document.createElement('div');
        element.className = 'user-location-marker';
        element.innerHTML = '<span></span>';
        state.gpsMarker = new maplibregl.Marker({ element, anchor: 'center' }).setLngLat([coords.longitude, coords.latitude]).addTo(state.map);
      } else {
        state.gpsMarker.setLngLat([coords.longitude, coords.latitude]);
      }
      if (!previous) state.map.flyTo({ center: [coords.longitude, coords.latitude], zoom: 15, duration: 950 });
    }
    if ((!state.lastWeather || Date.now() - state.lastWeather > 12 * 60 * 1000) && Date.now() - state.lastWeatherAttemptAt > 12 * 60 * 1000) loadWeather(false);
    if (state.navActive && previous) updateNavigationProgress();
    updateConnection('GPS connected', true);
  }

  function onLocationError(error) {
    let message = 'Could not get your location.';
    if (error.code === 1) message = 'Location permission was denied. Allow Location in iPhone Settings for Safari.';
    if (error.code === 2) message = 'Your iPhone could not determine a location. Try again outdoors.';
    if (error.code === 3) message = 'Location request timed out. Tap the location button to retry.';
    $('gpsStatus').innerHTML = '<span class="status-dot"></span> Location unavailable';
    $('gpsStatus').classList.remove('active');
    $('speedValue').textContent = '—';
    $('speedSummary').textContent = 'Waiting for GPS';
    setMessage(message);
    toast(message, 5000);
    updateConnection('GPS unavailable', false);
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

    if (!state.current) {
      setMessage('Requesting your GPS location…');
      startGPS();
      toast('Allow location access, then tap Get directions again when your position appears.');
      return;
    }

    let origin = state.current;
    const manualOrigin = $('originField').value.trim();
    if (manualOrigin && !/^my location$/i.test(manualOrigin)) {
      setMessage('Looking up the starting point…');
      try {
        const originResults = await geocode(manualOrigin);
        if (!originResults.length) throw new Error('Could not find that starting point.');
        origin = { lat: originResults[0].lat, lon: originResults[0].lon };
      } catch (error) { toast(error.message); return; }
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
    const text = prompt.toLowerCase();
    if (text.includes('weather') || text.includes('forecast')) {
      if (!state.current) return 'Tap the location button first. Then open Weather and I can show local conditions.';
      loadWeather(true); return 'I opened the local weather panel for your current location.';
    }
    if (text.includes('route') || text.includes('direction') || text.includes('destination')) {
      return state.destination ? `Your selected destination is ${state.destination.name}. Tap Get directions to calculate a road route.` : 'Search for a destination first, then tap Get directions.';
    }
    if (text.includes('food') || text.includes('restaurant') || text.includes('coffee') || text.includes('cafe')) {
      if (!state.current) return 'Tap the location button, then choose Food or Cafés under Explore Nearby.';
      discover(text.includes('coffee') || text.includes('cafe') ? 'cafe' : 'restaurant');
      return 'I searched nearby places. Check the results in Explore Nearby.';
    }
    if (text.includes('time')) return `Your device's local time is ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`;
    if (text.includes('help')) return 'Use Search to choose a destination, allow GPS, then tap Get directions. Nearby categories can help you find places around your current location.';
    return 'This prototype has a basic command assistant, not a connected generative AI model yet. Try asking about weather, time, food, or directions.';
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
})();
