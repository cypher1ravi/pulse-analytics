import { fmtNum, fmtDate, countryName, countryFlag, esc } from "./format.js";
import { areaChart, hourBars, barList, donutChart } from "./charts.js";

// State
const state = {
  site: "ravindrachaubey.vercel.app",
  sites: [],
  unassigned: [], // monitors not attached to a site (e.g. an API health check)
  days: 30,
  tab: "overview",
  metric: "views", // for traffic chart: views or visitors
  stats: null,
  uptime: null,
  live: 0,
  liveElapsedSec: 0,
  searchQuery: "",
};

const TABS = ["overview", "pages", "sources", "events", "uptime", "sites"];

/** The API only returns days that had visits; fill the gaps with 0 so the chart shows quiet days.
 *  Days are local dates, matching the server, which groups by the tz we send. */
function fillDays(daily, days) {
  const byDay = new Map(daily.map((d) => [d.day, d]));
  const out = [];
  const today = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    out.push(byDay.get(day) ?? { day, views: 0, visitors: 0 });
  }
  return out;
}

// Auto-detect user timezone offset in minutes: -new Date().getTimezoneOffset()
const userTzMinutes = -new Date().getTimezoneOffset();

// Parse initial URL query params
function initUrlState() {
  const params = new URLSearchParams(window.location.search);
  if (params.has("site")) state.site = params.get("site");
  if (params.has("days")) {
    const d = parseInt(params.get("days"), 10);
    if ([7, 30, 90, 365].includes(d)) state.days = d;
  }
  if (params.has("tab")) {
    const t = params.get("tab");
    if (TABS.includes(t)) state.tab = t;
  }
}

function updateUrl() {
  const params = new URLSearchParams();
  params.set("site", state.site);
  params.set("days", String(state.days));
  params.set("tab", state.tab);
  const newUrl = `${window.location.pathname}?${params.toString()}`;
  window.history.replaceState({}, "", newUrl);
}

// Theme handling (initial theme is set by the inline script in <head>)
function initTheme() {
  const root = document.documentElement;
  const toggleBtn = document.getElementById("theme-toggle");
  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      const next = root.dataset.theme === "dark" ? "light" : "dark";
      root.dataset.theme = next;
      try {
        localStorage.setItem("pulse_theme", next);
      } catch (_) {}
      renderCharts();
    });
  }
}

// Format helpers for uptime
function barColor(uptime) {
  if (uptime == null) return "var(--empty)";
  if (uptime >= 99.5) return "var(--up)";
  if (uptime >= 95) return "var(--warn)";
  return "var(--down)";
}

function fmtUptimePct(v) {
  return v == null ? "—" : `${Number(v).toFixed(2)}%`;
}

// Fetch stats from API
async function fetchStats() {
  document.body.classList.add("loading");
  document.getElementById("error-banner")?.setAttribute("hidden", "true");

  try {
    const url = `/api/stats?site=${encodeURIComponent(state.site)}&days=${state.days}&tz=${userTzMinutes}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    data.daily = fillDays(data.daily ?? [], state.days);
    state.stats = data;
    renderAll();
  } catch (err) {
    console.error("Failed to load stats:", err);
    document.getElementById("error-banner")?.removeAttribute("hidden");
  } finally {
    document.body.classList.remove("loading");
  }
}

// Fetch live visitors
async function fetchLive() {
  try {
    const url = `/api/live?site=${encodeURIComponent(state.site)}`;
    const res = await fetch(url);
    if (!res.ok) return;
    const data = await res.json();
    state.live = Number(data.live ?? 0);
    state.liveElapsedSec = 0;
    renderLiveBar();
  } catch (err) {
    console.warn("Live fetch failed:", err);
  }
}

// Fetch sites from API
async function fetchSites() {
  try {
    const res = await fetch("/api/sites");
    if (!res.ok) return;
    const data = await res.json();
    const sites = Array.isArray(data.sites) ? data.sites : [];
    state.sites = sites;
    state.unassigned = Array.isArray(data.unassigned_monitors) ? data.unassigned_monitors : [];

    // Update site-picker dropdown
    const picker = document.getElementById("site-picker");
    if (picker) {
      picker.innerHTML = "";
      for (const s of sites) {
        const opt = document.createElement("option");
        opt.value = s.domain;
        opt.textContent = s.name || s.domain; // the domain is shown under the name in the sidebar
        opt.title = s.domain;
        picker.appendChild(opt);
      }
      const exists = sites.some((s) => s.domain === state.site);
      if (!exists && sites.length > 0) {
        const params = new URLSearchParams(window.location.search);
        if (!params.has("site")) {
          state.site = sites[0].domain;
          updateUrl();
        }
      }
      picker.value = state.site;
    }

    const handleEl = document.getElementById("sidebar-site-handle");
    if (handleEl) handleEl.textContent = state.site;

    const monSiteSelect = document.getElementById("select-mon-site");
    if (monSiteSelect) {
      monSiteSelect.innerHTML = '<option value="">None (uptime only)</option>';
      for (const s of sites) {
        const opt = document.createElement("option");
        opt.value = s.domain;
        opt.textContent = s.name ? `${s.name} (${s.domain})` : s.domain;
        monSiteSelect.appendChild(opt);
      }
    }

    renderSitesList();
  } catch (err) {
    console.warn("Failed to load sites:", err);
  }
}

// Fetch uptime from API
const uptimeVisible = () => state.tab === "uptime" || state.tab === "sites";

async function fetchUptime() {
  if (!uptimeVisible()) return;
  try {
    const res = await fetch("/api/uptime");
    if (!res.ok) return;
    const data = await res.json();
    state.uptime = data;
    renderUptime();
    renderSitesList();
  } catch (err) {
    console.warn("Failed to load uptime:", err);
  }
}

// Render Header & KPIs for Analytics
function renderHeaderAndKpis() {
  const stats = state.stats;
  if (!stats) return;

  if (state.tab !== "uptime" && state.tab !== "sites") {
    const subEl = document.getElementById("page-subtitle");
    if (subEl) {
      const sinceText = stats.since ? fmtDate(stats.since) : "";
      subEl.textContent = `Since ${sinceText} · ${fmtNum(stats.views)} views`;
    }
  }

  const rangeMap = { 7: "Last 7 days", 30: "Last 30 days", 90: "Last 90 days", 365: "Last 1 year" };
  const liveRangeEl = document.getElementById("live-range");
  if (liveRangeEl) liveRangeEl.textContent = rangeMap[state.days] || `Last ${state.days} days`;

  setKpiValue("kpi-views", fmtNum(stats.views));
  setKpiValue("kpi-visitors", fmtNum(stats.visitors));
  const countryCount = stats.countries ? stats.countries.length : 0;
  setKpiValue("kpi-countries", countryCount >= 10 ? "10+" : String(countryCount));
  // One decimal for small numbers, so 20 views in 30 days reads 0.7, not 1.
  const avg = stats.views / Math.max(state.days, 1);
  const avgRounded = avg < 10 ? Math.round(avg * 10) / 10 : Math.round(avg);
  setKpiValue("kpi-avg", fmtNum(avgRounded), avgRounded === 1 ? " view" : " views");

  const emptyEl = document.getElementById("empty-state");
  if (emptyEl) {
    if (stats.views === 0) {
      emptyEl.removeAttribute("hidden");
    } else {
      emptyEl.setAttribute("hidden", "true");
    }
  }
}

function setKpiValue(id, value, suffix = "") {
  const card = document.getElementById(id);
  if (!card) return;
  const numEl = card.querySelector(".kpi-number");
  if (!numEl) return;
  numEl.innerHTML = `${esc(String(value))}${suffix ? `<span class="kpi-suffix">${esc(suffix)}</span>` : ""}`;
}

// Render Uptime Tab
function renderUptime() {
  const data = state.uptime;
  if (!data || !Array.isArray(data.monitors)) return;

  const monitors = data.monitors;
  const upCount = monitors.filter((m) => m.up === true).length;
  const totalCount = monitors.length;

  // KPI 1: Monitors up
  setKpiValue("kpi-uptime-monitors", `${upCount} / ${totalCount}`);

  // KPI 2: Uptime · 30 days
  const monitorsWith30d = monitors.filter((m) => m.uptime_30d != null);
  const avg30d = monitorsWith30d.length > 0
    ? monitorsWith30d.reduce((sum, m) => sum + m.uptime_30d, 0) / monitorsWith30d.length
    : null;
  setKpiValue("kpi-uptime-pct", avg30d != null ? `${avg30d.toFixed(2)}%` : "—");

  // KPI 3: Avg response
  const monitorsWithMs = monitors.filter((m) => m.avg_ms_24h != null);
  const avgMs = monitorsWithMs.length > 0
    ? Math.round(monitorsWithMs.reduce((sum, m) => sum + m.avg_ms_24h, 0) / monitorsWithMs.length)
    : null;
  setKpiValue("kpi-uptime-avg", avgMs != null ? `${avgMs} ms` : "—");

  // KPI 4: days (per monitor) with any downtime in the last 30 days
  let incidents = 0;
  for (const m of monitors) {
    if (Array.isArray(m.daily)) {
      for (const d of m.daily) {
        if (d.uptime !== null && d.uptime < 100) incidents++;
      }
    }
  }
  setKpiValue("kpi-uptime-incidents", String(incidents));

  // Render Monitor Cards
  const listEl = document.getElementById("uptime-monitors-list");
  if (!listEl) return;

  if (monitors.length === 0) {
    listEl.innerHTML = `<div class="empty-state" style="padding: 24px 0; text-align: center; color: var(--ink-3);">No monitors configured yet. Add one in the Sites tab.</div>`;
    return;
  }

  listEl.innerHTML = monitors
    .map((m) => {
      const stateClass = m.up == null ? "pending" : m.up ? "up" : "down";
      const stateLabel = m.up == null ? "Pending" : m.up ? "Operational" : "Down";
      const bars = (m.daily || [])
        .map(
          (d) =>
            `<span class="monitor-bar" style="background:${barColor(d.uptime)}" title="${esc(d.day)}: ${fmtUptimePct(d.uptime)}"></span>`
        )
        .join("");

      return `
      <div class="monitor-card">
        <div class="monitor-card-header">
          <div class="monitor-title-group">
            <div class="monitor-title">
              <span class="status-dot ${stateClass}"></span>
              <span>${esc(m.monitor)}</span>
            </div>
            <a href="${esc(m.url)}" target="_blank" rel="noopener noreferrer" class="monitor-url">${esc(m.url.replace(/^https?:\/\//, ""))}</a>
          </div>
          <span class="status-badge ${stateClass}">${stateLabel}</span>
        </div>
        <div class="monitor-bars" aria-label="Uptime per day, last 30 days">${bars}</div>
        <div class="monitor-legend">
          <span>30 days ago</span>
          <span>Today</span>
        </div>
        <div class="monitor-stats">
          <div class="monitor-stat-item">
            <span class="monitor-stat-label">24 hours</span>
            <span class="monitor-stat-val">${fmtUptimePct(m.uptime_24h)}</span>
          </div>
          <div class="monitor-stat-item">
            <span class="monitor-stat-label">7 days</span>
            <span class="monitor-stat-val">${fmtUptimePct(m.uptime_7d)}</span>
          </div>
          <div class="monitor-stat-item">
            <span class="monitor-stat-label">30 days</span>
            <span class="monitor-stat-val">${fmtUptimePct(m.uptime_30d)}</span>
          </div>
          <div class="monitor-stat-item">
            <span class="monitor-stat-label">Avg response</span>
            <span class="monitor-stat-val">${m.avg_ms_24h == null ? "—" : `${m.avg_ms_24h} ms`}</span>
          </div>
        </div>
      </div>`;
    })
    .join("");
}

// Render Sites List
function renderSitesList() {
  const container = document.getElementById("sites-list");
  if (!container) return;

  const sites = state.sites || [];
  const uptimeMap = new Map();
  if (state.uptime && Array.isArray(state.uptime.monitors)) {
    for (const m of state.uptime.monitors) {
      uptimeMap.set(m.monitor, m);
    }
  }

  const unassigned = state.unassigned || [];
  if (sites.length === 0 && unassigned.length === 0) {
    container.innerHTML = `<div class="empty-state" style="padding: 24px 0; text-align: center; color: var(--ink-3);">No sites tracked yet. Use the form below to add your first site.</div>`;
    return;
  }

  const origin = window.location.origin;

  const cards = sites.map((s) => ({ ...s, standalone: false }));
  if (unassigned.length) cards.push({ name: "Other monitors", domain: "", monitors: unassigned, standalone: true });

  container.innerHTML = cards
    .map((s) => {
      const snippet = `<script defer src="${origin}/pulse.js" data-endpoint="${origin}/collect"></script>`;
      const monitorsHtml = (s.monitors || [])
        .map((m) => {
          const u = uptimeMap.get(m.name);
          const upState = u ? (u.up == null ? "pending" : u.up ? "up" : "down") : "pending";
          const resMs = u && u.avg_ms_24h != null ? `${u.avg_ms_24h} ms` : "";

          return `
          <div class="site-monitor-row">
            <div class="site-monitor-info">
              <span class="status-dot ${upState}"></span>
              <strong>${esc(m.name)}</strong>
              <a href="${esc(m.url)}" target="_blank" rel="noopener noreferrer" class="site-monitor-url">${esc(m.url)}</a>
            </div>
            <div class="site-monitor-meta">
              ${resMs ? `<span style="font-size: 11.5px; color: var(--ink-2);">${esc(resMs)}</span>` : ""}
              <button type="button" class="btn-del-sm" data-action="delete-monitor" data-mon-id="${m.id}" data-mon-name="${esc(m.name)}" title="Delete monitor">✕</button>
            </div>
          </div>`;
        })
        .join("");

      return `
      <div class="site-item-card">
        <div class="site-item-header">
          <div class="site-item-title-wrap">
            <span class="site-item-name">${esc(s.name || s.domain)}</span>
            <span class="site-item-domain">${s.standalone ? "Uptime only, not linked to a site" : esc(s.domain)}</span>
          </div>
          ${s.standalone ? "" : `<button type="button" class="btn-danger" data-action="delete-site" data-domain="${esc(s.domain)}">Delete site</button>`}
        </div>
${s.standalone ? "" : `
        <div class="snippet-box">
          <code class="snippet-code">${esc(snippet)}</code>
          <button type="button" class="btn-copy" data-snippet="${esc(snippet)}">Copy snippet</button>
        </div>`}

        <div class="site-monitors-sublist">
          <span class="site-monitors-heading">Monitors</span>
          ${monitorsHtml || '<div style="font-size: 12px; color: var(--ink-3);">No monitors attached.</div>'}
        </div>
      </div>`;
    })
    .join("");

  // Event handlers
  container.querySelectorAll(".btn-copy").forEach((btn) => {
    btn.addEventListener("click", () => {
      const code = btn.getAttribute("data-snippet");
      if (code && navigator.clipboard) {
        navigator.clipboard.writeText(code).then(() => {
          const original = btn.textContent;
          btn.textContent = "Copied";
          setTimeout(() => { btn.textContent = original; }, 2000);
        }).catch(() => {});
      }
    });
  });

  container.querySelectorAll("[data-action='delete-site']").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const domain = btn.getAttribute("data-domain");
      if (!domain) return;
      if (!confirm(`Are you sure you want to delete site "${domain}" and its monitors? Analytics history will be preserved.`)) return;

      const token = await getAdminToken();
      if (!token) return;

      try {
        const res = await fetch(`/api/sites/${encodeURIComponent(domain)}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) {
          clearAdminToken();
          alert("Invalid ADMIN_TOKEN.");
          return;
        }
        if (res.status === 403) {
          alert("Admin API is disabled (ADMIN_TOKEN not set on server).");
          return;
        }
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          alert(data.error || `Failed with status ${res.status}`);
          return;
        }
        await fetchSites();
        await fetchUptime();
      } catch (err) {
        alert(`Error deleting site: ${err.message}`);
      }
    });
  });

  container.querySelectorAll("[data-action='delete-monitor']").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-mon-id");
      const name = btn.getAttribute("data-mon-name");
      if (!id) return;
      if (!confirm(`Delete monitor "${name}"?`)) return;

      const token = await getAdminToken();
      if (!token) return;

      try {
        const res = await fetch(`/api/monitors/${id}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) {
          clearAdminToken();
          alert("Invalid ADMIN_TOKEN.");
          return;
        }
        if (res.status === 403) {
          alert("Admin API is disabled (ADMIN_TOKEN not set on server).");
          return;
        }
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          alert(data.error || `Failed with status ${res.status}`);
          return;
        }
        await fetchSites();
        await fetchUptime();
      } catch (err) {
        alert(`Error deleting monitor: ${err.message}`);
      }
    });
  });
}

// Admin Token Management
let adminTokenResolver = null;

function clearAdminToken() {
  try {
    sessionStorage.removeItem("pulse_admin_token");
  } catch (_) {}
}

function getStoredAdminToken() {
  try {
    return sessionStorage.getItem("pulse_admin_token");
  } catch (_) {
    return null;
  }
}

function setStoredAdminToken(token) {
  try {
    sessionStorage.setItem("pulse_admin_token", token);
  } catch (_) {}
}

async function getAdminToken() {
  const stored = getStoredAdminToken();
  if (stored) return stored;

  const dialog = document.getElementById("dialog-admin-token");
  if (!dialog || typeof dialog.showModal !== "function") {
    const promptVal = prompt("Enter ADMIN_TOKEN:");
    if (promptVal) setStoredAdminToken(promptVal);
    return promptVal;
  }

  const input = document.getElementById("input-admin-token");
  const msgEl = document.getElementById("dialog-token-msg");
  if (input) input.value = "";
  if (msgEl) {
    msgEl.setAttribute("hidden", "true");
    msgEl.textContent = "";
  }

  dialog.showModal();

  return new Promise((resolve) => {
    adminTokenResolver = resolve;
  });
}

function setupAdminDialog() {
  const dialog = document.getElementById("dialog-admin-token");
  const form = document.getElementById("form-admin-token");
  const cancelBtn = document.getElementById("btn-cancel-token");

  if (!dialog || !form) return;

  cancelBtn?.addEventListener("click", () => dialog.close());
  // Covers Cancel, Esc and submit: whoever is waiting gets an answer exactly once.
  dialog.addEventListener("close", () => {
    if (adminTokenResolver) {
      adminTokenResolver(null);
      adminTokenResolver = null;
    }
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = document.getElementById("input-admin-token");
    const val = input ? input.value.trim() : "";
    if (!val) return;
    setStoredAdminToken(val);
    if (adminTokenResolver) {
      adminTokenResolver(val);
      adminTokenResolver = null;
    }
    dialog.close();
  });
}

function setupAdminForms() {
  const siteForm = document.getElementById("form-add-site");
  const siteMsg = document.getElementById("site-form-msg");

  siteForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const domainInput = document.getElementById("input-site-domain");
    const nameInput = document.getElementById("input-site-name");
    const checkMon = document.getElementById("check-site-monitor");

    const domain = domainInput ? domainInput.value.trim() : "";
    const name = nameInput ? nameInput.value.trim() : "";
    const monitor = checkMon ? checkMon.checked : true;

    if (!domain || !name) return;
    if (siteMsg) siteMsg.setAttribute("hidden", "true");

    const token = await getAdminToken();
    if (!token) return;

    try {
      const res = await fetch("/api/sites", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ domain, name, monitor }),
      });

      const data = await res.json().catch(() => ({}));

      if (res.status === 401) {
        clearAdminToken();
        showFormMsg(siteMsg, "error", "Invalid ADMIN_TOKEN.");
        return;
      }
      if (res.status === 403) {
        showFormMsg(siteMsg, "error", "Admin API is disabled (ADMIN_TOKEN not configured).");
        return;
      }
      if (!res.ok) {
        showFormMsg(siteMsg, "error", data.error || `HTTP ${res.status}`);
        return;
      }

      showFormMsg(siteMsg, "success", `Added ${data.site?.domain ?? domain}. Copy its snippet below to start tracking.`);
      siteForm.reset();
      if (checkMon) checkMon.checked = true;

      await fetchSites();
      await fetchUptime();
    } catch (err) {
      showFormMsg(siteMsg, "error", `Network error: ${err.message}`);
    }
  });

  const monForm = document.getElementById("form-add-monitor");
  const monMsg = document.getElementById("mon-form-msg");

  monForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nameInput = document.getElementById("input-mon-name");
    const urlInput = document.getElementById("input-mon-url");
    const siteSelect = document.getElementById("select-mon-site");
    const statusInput = document.getElementById("input-mon-status");
    const containInput = document.getElementById("input-mon-contain");

    const name = nameInput ? nameInput.value.trim() : "";
    const url = urlInput ? urlInput.value.trim() : "";
    const siteDomain = siteSelect && siteSelect.value ? siteSelect.value : undefined;
    const expectStatus = statusInput && statusInput.value ? parseInt(statusInput.value, 10) : undefined;
    const mustContain = containInput && containInput.value ? containInput.value.trim() : undefined;

    if (!name || !url) return;
    if (monMsg) monMsg.setAttribute("hidden", "true");

    const token = await getAdminToken();
    if (!token) return;

    try {
      const res = await fetch("/api/monitors", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ name, url, siteDomain, expectStatus, mustContain }),
      });

      const data = await res.json().catch(() => ({}));

      if (res.status === 401) {
        clearAdminToken();
        showFormMsg(monMsg, "error", "Invalid ADMIN_TOKEN.");
        return;
      }
      if (res.status === 403) {
        showFormMsg(monMsg, "error", "Admin API is disabled (ADMIN_TOKEN not configured).");
        return;
      }
      if (!res.ok) {
        showFormMsg(monMsg, "error", data.error || `HTTP ${res.status}`);
        return;
      }

      showFormMsg(monMsg, "success", `Added monitor "${name}". It is checked from the next minute.`);
      monForm.reset();

      await fetchSites();
      await fetchUptime();
    } catch (err) {
      showFormMsg(monMsg, "error", `Network error: ${err.message}`);
    }
  });
}

function showFormMsg(el, type, text) {
  if (!el) return;
  el.className = `form-msg ${type}`;
  el.textContent = text;
  el.removeAttribute("hidden");
}

// Render Charts
function renderCharts() {
  const stats = state.stats;
  if (!stats) return;

  const trafficContainer = document.getElementById("chart-traffic");
  if (trafficContainer) {
    areaChart(trafficContainer, stats.daily, state.metric);
  }

  const hoursContainer = document.getElementById("chart-hours");
  if (hoursContainer) {
    hourBars(hoursContainer, stats.hours || []);
  }

  const devicesContainer = document.getElementById("chart-devices");
  if (devicesContainer) {
    donutChart(devicesContainer, stats.devices || []);
  }
}

// Filter items by search query
function filterItems(items, query) {
  if (!query) return items;
  const q = query.toLowerCase().trim();
  return items.filter((item) => (item.name || "").toLowerCase().includes(q));
}

// Render Lists
function renderLists() {
  const stats = state.stats;
  if (!stats) return;

  const q = state.searchQuery;

  // Overview lists
  const pagesEl = document.getElementById("list-pages");
  if (pagesEl) {
    barList(pagesEl, filterItems(stats.pages || [], q), { max: 6 });
  }

  const sourcesEl = document.getElementById("list-sources");
  if (sourcesEl) {
    barList(sourcesEl, filterItems(stats.referrers || [], q), { max: 6 });
  }

  const countriesEl = document.getElementById("list-countries");
  if (countriesEl) {
    barList(countriesEl, filterItems(stats.countries || [], q), {
      max: 6,
      formatName: (code) => {
        if (!code || code === "Direct / unknown") return code;
        return `${countryFlag(code)} ${countryName(code)}`;
      },
    });
  }

  // Pages tab lists
  const pagesFullEl = document.getElementById("list-pages-full");
  if (pagesFullEl) {
    barList(pagesFullEl, filterItems(stats.pages || [], q), { max: 50 });
  }

  const browsersEl = document.getElementById("list-browsers");
  if (browsersEl) {
    barList(browsersEl, filterItems(stats.browsers || [], q), { max: 10 });
  }

  // Sources tab lists
  const referrersEl = document.getElementById("list-referrers");
  if (referrersEl) {
    barList(referrersEl, filterItems(stats.referrers || [], q), { max: 50 });
  }

  const countriesFullEl = document.getElementById("list-countries-full");
  if (countriesFullEl) {
    barList(countriesFullEl, filterItems(stats.countries || [], q), {
      max: 50,
      formatName: (code) => {
        if (!code || code === "Direct / unknown") return code;
        return `${countryFlag(code)} ${countryName(code)}`;
      },
    });
  }

  // Events tab list
  const eventsEl = document.getElementById("list-events");
  const eventsEmptyEl = document.getElementById("events-empty");
  if (eventsEl) {
    const evts = filterItems(stats.events || [], q);
    if (evts.length === 0) {
      if (eventsEmptyEl) eventsEmptyEl.style.display = "block";
      const existingList = eventsEl.querySelector(".bar-list");
      if (existingList) existingList.remove();
    } else {
      if (eventsEmptyEl) eventsEmptyEl.style.display = "none";
      barList(eventsEl, evts, { max: 50, valueKey: "count" });
    }
  }
}

// Render Live Bar
function renderLiveBar() {
  const visitorsEl = document.getElementById("live-visitors");
  if (visitorsEl) visitorsEl.textContent = fmtNum(state.live);

  const agoEl = document.getElementById("live-ago");
  if (agoEl) {
    const s = Math.min(state.liveElapsedSec, 30);
    agoEl.textContent = s === 0 ? "Updated just now" : `Updated ${s}s ago · next in ${30 - s}s`;
  }

  const progressEl = document.getElementById("live-progress");
  if (progressEl) {
    const pct = Math.min((state.liveElapsedSec / 30) * 100, 100);
    progressEl.style.width = `${pct}%`;
  }
}

function renderAll() {
  renderHeaderAndKpis();
  renderCharts();
  renderLists();
}

// Tab Switching
function switchTab(tabName) {
  state.tab = tabName;
  updateUrl();

  // Update tabs
  document.querySelectorAll(".tabs .tab").forEach((btn) => {
    const isTarget = btn.id === `tab-${tabName}`;
    btn.classList.toggle("active", isTarget);
    btn.setAttribute("aria-selected", isTarget ? "true" : "false");
    btn.setAttribute("tabindex", isTarget ? "0" : "-1");
    // On narrow screens the tab row scrolls; keep the active tab in view.
    if (isTarget) btn.scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  // Update panels
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    const isTarget = panel.id === `panel-${tabName}`;
    panel.classList.toggle("active", isTarget);
    if (isTarget) {
      panel.removeAttribute("hidden");
    } else {
      panel.setAttribute("hidden", "true");
    }
  });

  // Update breadcrumb and page headers
  const breadcrumbCurrent = document.querySelector(".breadcrumb ol li[aria-current='page']");
  const pageTitle = document.getElementById("page-title");
  const pageSubtitle = document.getElementById("page-subtitle");
  const rangeChipsWrap = document.getElementById("range-chips-wrap");

  const titles = {
    overview: "Overview",
    pages: "Pages",
    sources: "Sources",
    events: "Events",
    uptime: "Uptime",
    sites: "Sites",
  };

  if (breadcrumbCurrent) {
    breadcrumbCurrent.textContent = titles[tabName] || "Overview";
  }

  if (tabName === "uptime") {
    if (pageTitle) pageTitle.textContent = "Uptime";
    if (pageSubtitle) pageSubtitle.textContent = "Checked every minute from Cloudflare's network";
    rangeChipsWrap?.setAttribute("hidden", "true");
    fetchUptime();
  } else if (tabName === "sites") {
    if (pageTitle) pageTitle.textContent = "Sites";
    if (pageSubtitle) pageSubtitle.textContent = "Manage tracked domains and monitor endpoints";
    rangeChipsWrap?.setAttribute("hidden", "true");
    fetchSites();
    fetchUptime();
  } else {
    if (pageTitle) pageTitle.textContent = "Stats";
    rangeChipsWrap?.removeAttribute("hidden");
    renderHeaderAndKpis();
  }

  // Update sidebar active item
  document.querySelectorAll(".nav-item[data-tab]").forEach((item) => {
    const isActive = item.dataset.tab === tabName;
    item.classList.toggle("active", isActive);
    if (isActive) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });

  // Re-render charts for newly visible panels
  renderCharts();
}

// Range Switching
function setRange(days) {
  state.days = days;
  updateUrl();

  document.querySelectorAll(".range-chips .range-chip").forEach((chip) => {
    const d = parseInt(chip.getAttribute("data-days"), 10);
    const isSelected = d === days;
    chip.classList.toggle("selected", isSelected);
    chip.setAttribute("aria-checked", isSelected ? "true" : "false");
  });

  fetchStats();
}

// Event Listeners
function setupEvents() {
  // Range chips
  document.querySelectorAll(".range-chips .range-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const d = parseInt(chip.getAttribute("data-days"), 10);
      if (d && d !== state.days) setRange(d);
    });
  });

  // Tabs
  document.querySelectorAll(".tabs .tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      const tabName = tab.id.replace("tab-", "");
      switchTab(tabName);
    });

    // Keyboard navigation (arrow keys)
    tab.addEventListener("keydown", (e) => {
      const tabs = Array.from(document.querySelectorAll(".tabs .tab"));
      const idx = tabs.indexOf(tab);
      if (e.key === "ArrowRight") {
        const next = tabs[(idx + 1) % tabs.length];
        next.focus();
        next.click();
      } else if (e.key === "ArrowLeft") {
        const prev = tabs[(idx - 1 + tabs.length) % tabs.length];
        prev.focus();
        prev.click();
      }
    });
  });

  // Sidebar items and "See all ›" buttons both carry data-tab
  document.querySelectorAll("[data-tab]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      switchTab(el.dataset.tab);
    });
  });

  // Site picker
  const picker = document.getElementById("site-picker");
  if (picker) {
    picker.addEventListener("change", (e) => {
      state.site = e.target.value;
      updateUrl();
      const handleEl = document.getElementById("sidebar-site-handle");
      if (handleEl) handleEl.textContent = state.site;
      fetchStats();
      fetchLive();
    });
  }

  // Chart Metric Toggle (Views / Visitors)
  document.querySelectorAll(".chart-toggle .toggle-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const m = btn.getAttribute("data-metric");
      if (m && m !== state.metric) {
        state.metric = m;
        document.querySelectorAll(".chart-toggle .toggle-btn").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        const container = document.getElementById("chart-traffic");
        if (container && state.stats) {
          areaChart(container, state.stats.daily, state.metric);
        }
      }
    });
  });

  // Search input filter
  const searchInput = document.querySelector(".search-input");
  if (searchInput) {
    searchInput.addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderLists();
    });
  }

  // Sidebar collapse toggle
  const collapseBtn = document.querySelector(".btn-collapse");
  const sidebar = document.querySelector(".sidebar");
  if (collapseBtn && sidebar) {
    collapseBtn.addEventListener("click", () => {
      sidebar.classList.toggle("collapsed");
    });
  }

  // Retry button
  document.getElementById("btn-retry")?.addEventListener("click", () => {
    fetchStats();
  });

  // Empty state "Try a longer range"
  document.querySelector(".empty-chip")?.addEventListener("click", () => {
    setRange(365);
  });

  // Refresh button in live bar
  document.getElementById("btn-refresh")?.addEventListener("click", () => {
    fetchStats();
    fetchLive();
    fetchUptime();
  });

  // Window resize debounced re-render
  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      renderCharts();
    }, 150);
  });
}

// Live polling timer (every 1 second tick for progress bar, fetch every 30s)
function startLivePolling() {
  fetchLive();

  setInterval(() => {
    if (document.hidden) return; // pause when tab is hidden
    state.liveElapsedSec++;

    if (state.liveElapsedSec >= 30) {
      state.liveElapsedSec = 0;
      fetchLive();
      fetchUptime();
    } else {
      renderLiveBar();
    }
  }, 1000);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      fetchLive();
      fetchUptime();
    }
  });
}

// App Initialization
function init() {
  initUrlState();
  initTheme();
  setupEvents();
  setupAdminDialog();
  setupAdminForms();

  // Apply initial range and tab
  document.querySelectorAll(".range-chips .range-chip").forEach((chip) => {
    const d = parseInt(chip.getAttribute("data-days"), 10);
    const isSelected = d === state.days;
    chip.classList.toggle("selected", isSelected);
    chip.setAttribute("aria-checked", isSelected ? "true" : "false");
  });

  switchTab(state.tab);
  fetchSites();
  fetchStats();
  startLivePolling();
}

// Run when DOM is ready
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
