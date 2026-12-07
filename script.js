"use strict";

/* ==========================================================================
   Config
   ========================================================================== */
const GEO_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const DEFAULT_PLACE = "Lagos"; // searched on first load
const IMG = "./assets/images/";
const SUGGESTION_LIMIT = 5;
const HOUR_ROW_HEIGHT = 76; // 60px row + 16px gap (keep in sync with style.css)

/* WMO weather codes -> icon + readable label (Open-Meteo docs) */
const WEATHER = [
  { codes: [0, 1], icon: "icon-sunny.webp", label: "Sunny" },
  { codes: [2], icon: "icon-partly-cloudy.webp", label: "Partly cloudy" },
  { codes: [3], icon: "icon-overcast.webp", label: "Overcast" },
  { codes: [45, 48], icon: "icon-fog.webp", label: "Fog" },
  { codes: [51, 53, 55, 56, 57], icon: "icon-drizzle.webp", label: "Drizzle" },
  { codes: [61, 63, 65, 66, 67, 80, 81, 82], icon: "icon-rain.webp", label: "Rain" },
  { codes: [71, 73, 75, 77, 85, 86], icon: "icon-snow.webp", label: "Snow" },
  { codes: [95, 96, 99], icon: "icon-storm.webp", label: "Thunderstorm" },
];

const DEFAULT_UNITS = { temp: "c", wind: "kmh", precip: "mm" };

/* ==========================================================================
   State
   ========================================================================== */
const state = {
  units: loadUnits(),
  place: null,        // { name, country, latitude, longitude }
  data: null,         // raw metric response from Open-Meteo
  selectedDay: null,  // "YYYY-MM-DD"
  suggestions: [],
  activeSuggestion: -1,
  lastAction: null,   // function re-run by the Retry button
};

/* ==========================================================================
   DOM
   ========================================================================== */
const $ = (id) => document.getElementById(id);

const el = {
  searchArea: $("searchArea"),
  form: $("searchForm"),
  input: $("searchInput"),
  suggestions: $("suggestions"),
  noResults: $("noResults"),
  errorState: $("errorState"),
  retryBtn: $("retryBtn"),
  weather: $("weather"),
  today: $("today"),
  todayLoading: $("todayLoading"),
  todayContent: $("todayContent"),
  todayIcon: $("todayIcon"),
  city: $("city"),
  date: $("date"),
  temp: $("temp"),
  feels: $("feels"),
  humidity: $("humidity"),
  wind: $("wind"),
  precip: $("precip"),
  dailyList: $("dailyList"),
  hourlyList: $("hourlyList"),
  dayBtn: $("dayBtn"),
  dayLabel: $("dayLabel"),
  dayMenu: $("dayMenu"),
  unitsBtn: $("unitsBtn"),
  unitsMenu: $("unitsMenu"),
  unitsSwitch: $("unitsSwitch"),
};

/* ==========================================================================
   Helpers
   ========================================================================== */
function loadUnits() {
  try {
    const saved = JSON.parse(localStorage.getItem("weather-units"));
    if (saved && saved.temp && saved.wind && saved.precip) return saved;
  } catch (_) {
    /* storage unavailable or corrupt: fall back to defaults */
  }
  return { ...DEFAULT_UNITS };
}

function saveUnits() {
  try {
    localStorage.setItem("weather-units", JSON.stringify(state.units));
  } catch (_) {
    /* ignore */
  }
}

function weatherInfo(code) {
  return WEATHER.find((w) => w.codes.includes(code)) || WEATHER[2];
}

function round(value, decimals = 0) {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

/* Unit conversion: the API is always asked for metric, conversion is done
   client-side so toggling units never needs another request. */
function formatTemp(c) {
  const v = state.units.temp === "f" ? (c * 9) / 5 + 32 : c;
  return `${round(v)}°`;
}

function formatWind(kmh) {
  return state.units.wind === "mph"
    ? `${round(kmh / 1.609344)} mph`
    : `${round(kmh)} km/h`;
}

function formatPrecip(mm) {
  return state.units.precip === "in"
    ? `${round(mm / 25.4, 2)} in`
    : `${round(mm, 1)} mm`;
}

/* Dates come back as local-time strings for the place ("2025-08-05T15:00").
   Building them as UTC and formatting as UTC avoids any timezone shifting. */
function toDate(isoDay) {
  const [y, m, d] = isoDay.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function fmtDate(isoDay, options) {
  return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(toDate(isoDay));
}

function fmtHour(hour) {
  const suffix = hour >= 12 ? "PM" : "AM";
  return `${hour % 12 || 12} ${suffix}`;
}

/* ==========================================================================
   API
   ========================================================================== */
async function fetchJSON(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  return res.json();
}

async function geocode(query, count, signal) {
  const params = new URLSearchParams({ name: query, count, language: "en", format: "json" });
  const json = await fetchJSON(`${GEO_URL}?${params}`, signal);
  return json.results || [];
}

function fetchForecast(place) {
  const params = new URLSearchParams({
    latitude: place.latitude,
    longitude: place.longitude,
    current: "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,wind_speed_10m,weather_code",
    hourly: "temperature_2m,weather_code",
    daily: "weather_code,temperature_2m_max,temperature_2m_min",
    timezone: "auto",
    forecast_days: 7,
  });
  return fetchJSON(`${FORECAST_URL}?${params}`);
}

/* ==========================================================================
   View states
   ========================================================================== */
function showView(view) {
  el.errorState.hidden = view !== "error";
  el.searchArea.hidden = view === "error";
  el.noResults.hidden = view !== "empty";
  el.weather.hidden = view === "error" || view === "empty";
}

function renderLoading() {
  showView("weather");
  el.weather.setAttribute("aria-busy", "true");
  el.weather.classList.add("is-loading");
  el.today.classList.add("today--loading");
  el.todayLoading.hidden = false;
  el.todayContent.hidden = true;

  [el.feels, el.humidity, el.wind, el.precip].forEach((n) => (n.textContent = "—"));
  el.dayLabel.textContent = "–";
  el.dayBtn.disabled = true;
  closeMenu(el.dayBtn, el.dayMenu);

  el.dailyList.innerHTML = '<li class="skeleton"></li>'.repeat(7);
  el.hourlyList.innerHTML = '<li class="skeleton"></li>'.repeat(8);
}

function clearLoading() {
  el.weather.removeAttribute("aria-busy");
  el.weather.classList.remove("is-loading");
  el.today.classList.remove("today--loading");
  el.todayLoading.hidden = true;
  el.todayContent.hidden = false;
  el.dayBtn.disabled = false;
}

/* ==========================================================================
   Rendering
   ========================================================================== */
function renderWeather() {
  const { data, place } = state;
  if (!data || !place) return;

  const { current, daily } = data;
  const info = weatherInfo(current.weather_code);

  el.city.textContent = `${place.name}, ${place.country}`;
  el.date.textContent = fmtDate(current.time, {
    weekday: "long",
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  el.todayIcon.src = IMG + info.icon;
  el.todayIcon.alt = info.label;
  el.temp.textContent = formatTemp(current.temperature_2m);

  el.feels.textContent = formatTemp(current.apparent_temperature);
  el.humidity.textContent = `${round(current.relative_humidity_2m)}%`;
  el.wind.textContent = formatWind(current.wind_speed_10m);
  el.precip.textContent = formatPrecip(current.precipitation);

  renderDaily(daily);
  renderDayMenu(daily);
  renderHourly();
}

function renderDaily(daily) {
  el.dailyList.innerHTML = daily.time
    .map((day, i) => {
      const info = weatherInfo(daily.weather_code[i]);
      return `
        <li class="daily__item">
          <p class="daily__day">${fmtDate(day, { weekday: "short" })}</p>
          <img class="daily__icon" src="${IMG + info.icon}" alt="${info.label}" width="60" height="60">
          <p class="daily__temps">
            <span aria-label="High">${formatTemp(daily.temperature_2m_max[i])}</span>
            <span aria-label="Low">${formatTemp(daily.temperature_2m_min[i])}</span>
          </p>
        </li>`;
    })
    .join("");
}

function renderDayMenu(daily) {
  el.dayMenu.innerHTML = daily.time
    .map((day) => {
      const name = fmtDate(day, { weekday: "long" });
      const current = day === state.selectedDay;
      return `<button class="menu__item" type="button" data-day="${day}"${current ? ' aria-current="true"' : ""}>${name}</button>`;
    })
    .join("");
  el.dayLabel.textContent = fmtDate(state.selectedDay, { weekday: "long" });
}

function renderHourly() {
  const { hourly, current } = state.data;
  const day = state.selectedDay;

  let items = "";
  let scrollToIndex = 0;
  const currentHour = Number(current.time.slice(11, 13));
  const isToday = day === current.time.slice(0, 10);
  let row = 0;

  hourly.time.forEach((t, i) => {
    if (!t.startsWith(day)) return;
    const hour = Number(t.slice(11, 13));
    const info = weatherInfo(hourly.weather_code[i]);
    if (isToday && hour === currentHour) scrollToIndex = row;
    row += 1;

    items += `
      <li class="hourly__item">
        <img class="hourly__icon" src="${IMG + info.icon}" alt="${info.label}" width="40" height="40">
        <span class="hourly__time">${fmtHour(hour)}</span>
        <span class="hourly__temp">${formatTemp(hourly.temperature_2m[i])}</span>
      </li>`;
  });

  el.hourlyList.innerHTML = items;
  el.hourlyList.scrollTop = scrollToIndex * HOUR_ROW_HEIGHT;
  el.dayLabel.textContent = fmtDate(day, { weekday: "long" });
}

function renderUnitsMenu() {
  el.unitsMenu.querySelectorAll("[data-unit]").forEach((btn) => {
    const active = state.units[btn.dataset.unit] === btn.dataset.value;
    btn.setAttribute("aria-pressed", String(active));
  });

  const allImperial =
    state.units.temp === "f" && state.units.wind === "mph" && state.units.precip === "in";
  el.unitsSwitch.textContent = allImperial ? "Switch to Metric" : "Switch to Imperial";
}

/* ==========================================================================
   Loading a place
   ========================================================================== */
let weatherRequest = 0;

async function loadPlace(place) {
  const requestId = ++weatherRequest;
  state.place = place;
  state.lastAction = () => loadPlace(place);
  hideSuggestions();
  renderLoading();

  try {
    const data = await fetchForecast(place);
    if (requestId !== weatherRequest) return; // a newer request superseded this one

    state.data = data;
    state.selectedDay = data.current.time.slice(0, 10);
    clearLoading();
    showView("weather");
    renderWeather();
  } catch (err) {
    if (requestId !== weatherRequest) return;
    console.error(err);
    showView("error");
  }
}

async function searchAndLoad(query) {
  const requestId = ++weatherRequest;
  state.lastAction = () => searchAndLoad(query);
  hideSuggestions();
  renderLoading();

  try {
    const results = await geocode(query, 1);
    if (requestId !== weatherRequest) return;

    if (results.length === 0) {
      showView("empty");
      return;
    }
    await loadPlace(toPlace(results[0]));
  } catch (err) {
    if (requestId !== weatherRequest) return;
    console.error(err);
    showView("error");
  }
}

function toPlace(r) {
  return {
    name: r.name,
    country: r.country || r.admin1 || "",
    latitude: r.latitude,
    longitude: r.longitude,
  };
}

/* ==========================================================================
   Search suggestions (debounced, keyboard accessible)
   ========================================================================== */
let suggestTimer;
let suggestController;

function hideSuggestions() {
  clearTimeout(suggestTimer);
  if (suggestController) suggestController.abort();
  state.suggestions = [];
  state.activeSuggestion = -1;
  el.suggestions.hidden = true;
  el.suggestions.innerHTML = "";
  el.input.setAttribute("aria-expanded", "false");
  el.input.removeAttribute("aria-activedescendant");
}

function showSuggestionStatus(html) {
  el.suggestions.innerHTML = `<li class="suggestions__status" role="presentation">${html}</li>`;
  el.suggestions.hidden = false;
  el.input.setAttribute("aria-expanded", "true");
}

function renderSuggestions() {
  el.suggestions.innerHTML = "";
  state.suggestions.forEach((place, i) => {
    const li = document.createElement("li");
    li.className = "suggestions__item";
    li.id = `suggestion-${i}`;
    li.setAttribute("role", "option");
    li.setAttribute("aria-selected", "false");
    li.textContent = [place.name, place.admin1, place.country].filter(Boolean).join(", ");
    li.addEventListener("mousedown", (e) => e.preventDefault()); // keep input focus
    li.addEventListener("click", () => chooseSuggestion(i));
    el.suggestions.appendChild(li);
  });
  el.suggestions.hidden = false;
  el.input.setAttribute("aria-expanded", "true");
}

function setActiveSuggestion(index) {
  const items = el.suggestions.querySelectorAll(".suggestions__item");
  if (!items.length) return;
  state.activeSuggestion = (index + items.length) % items.length;
  items.forEach((item, i) => item.setAttribute("aria-selected", String(i === state.activeSuggestion)));
  el.input.setAttribute("aria-activedescendant", `suggestion-${state.activeSuggestion}`);
}

function chooseSuggestion(index) {
  const place = state.suggestions[index];
  if (!place) return;
  el.input.value = place.name;
  loadPlace(toPlace(place));
}

async function updateSuggestions() {
  const query = el.input.value.trim();
  if (query.length < 2) {
    hideSuggestions();
    return;
  }

  if (suggestController) suggestController.abort();
  suggestController = new AbortController();
  const { signal } = suggestController;

  showSuggestionStatus(
    `<img src="${IMG}icon-loading.svg" alt="" width="16" height="16"><span>Search in progress</span>`
  );

  try {
    const results = await geocode(query, SUGGESTION_LIMIT, signal);
    state.suggestions = results;
    state.activeSuggestion = -1;
    if (results.length) {
      renderSuggestions();
    } else {
      showSuggestionStatus("<span>No results found</span>");
    }
  } catch (err) {
    if (err.name === "AbortError") return;
    showSuggestionStatus("<span>Couldn’t load suggestions</span>");
  }
}

el.input.addEventListener("input", () => {
  clearTimeout(suggestTimer);
  suggestTimer = setTimeout(updateSuggestions, 300);
});

el.input.addEventListener("keydown", (e) => {
  const open = !el.suggestions.hidden && state.suggestions.length > 0;

  if (e.key === "ArrowDown" && open) {
    e.preventDefault();
    setActiveSuggestion(state.activeSuggestion + 1);
  } else if (e.key === "ArrowUp" && open) {
    e.preventDefault();
    setActiveSuggestion(state.activeSuggestion - 1);
  } else if (e.key === "Escape") {
    hideSuggestions();
  }
});

el.form.addEventListener("submit", (e) => {
  e.preventDefault();

  if (state.activeSuggestion >= 0 && state.suggestions[state.activeSuggestion]) {
    chooseSuggestion(state.activeSuggestion);
    return;
  }

  const query = el.input.value.trim();
  if (!query) {
    el.input.focus();
    return;
  }
  searchAndLoad(query);
});

/* ==========================================================================
   Dropdown menus (units + day selector)
   ========================================================================== */
function openMenu(button, menu) {
  menu.hidden = false;
  button.setAttribute("aria-expanded", "true");
}

function closeMenu(button, menu) {
  menu.hidden = true;
  button.setAttribute("aria-expanded", "false");
}

function toggleMenu(button, menu, other) {
  if (other) closeMenu(other.button, other.menu);
  if (menu.hidden) openMenu(button, menu);
  else closeMenu(button, menu);
}

el.unitsBtn.addEventListener("click", () =>
  toggleMenu(el.unitsBtn, el.unitsMenu, { button: el.dayBtn, menu: el.dayMenu })
);

el.dayBtn.addEventListener("click", () =>
  toggleMenu(el.dayBtn, el.dayMenu, { button: el.unitsBtn, menu: el.unitsMenu })
);

document.addEventListener("click", (e) => {
  if (!e.target.closest(".units")) closeMenu(el.unitsBtn, el.unitsMenu);
  if (!e.target.closest(".hourly__head .dropdown")) closeMenu(el.dayBtn, el.dayMenu);
  if (!e.target.closest(".search__field")) hideSuggestions();
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!el.unitsMenu.hidden) {
    closeMenu(el.unitsBtn, el.unitsMenu);
    el.unitsBtn.focus();
  }
  if (!el.dayMenu.hidden) {
    closeMenu(el.dayBtn, el.dayMenu);
    el.dayBtn.focus();
  }
});

/* Units */
function rerenderForUnits() {
  saveUnits();
  renderUnitsMenu();
  if (state.data) renderWeather();
}

el.unitsMenu.addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;

  if (btn === el.unitsSwitch) {
    const toImperial = el.unitsSwitch.textContent.includes("Imperial");
    state.units = toImperial ? { temp: "f", wind: "mph", precip: "in" } : { ...DEFAULT_UNITS };
  } else if (btn.dataset.unit) {
    state.units[btn.dataset.unit] = btn.dataset.value;
  } else {
    return;
  }
  rerenderForUnits();
});

/* Hourly day selector */
el.dayMenu.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-day]");
  if (!btn || !state.data) return;

  state.selectedDay = btn.dataset.day;
  renderDayMenu(state.data.daily);
  renderHourly();
  closeMenu(el.dayBtn, el.dayMenu);
  el.dayBtn.focus();
});

/* ==========================================================================
   Retry + init
   ========================================================================== */
el.retryBtn.addEventListener("click", () => {
  if (state.lastAction) state.lastAction();
  else searchAndLoad(DEFAULT_PLACE);
});

renderUnitsMenu();
searchAndLoad(DEFAULT_PLACE);
