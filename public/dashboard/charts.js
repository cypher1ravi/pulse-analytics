import { esc, fmtNum, fmtPct, fmtDate, fmtDateFull, fmtHour, fmtHourRange, niceMax } from "./format.js";

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

// Global tooltip instance
let tooltipEl = null;

function getTooltip() {
  if (!tooltipEl) {
    tooltipEl = document.createElement("div");
    tooltipEl.className = "chart-tooltip";
    document.body.appendChild(tooltipEl);
  }
  return tooltipEl;
}

function showTooltip(html, x, y) {
  const tip = getTooltip();
  tip.innerHTML = html;
  tip.style.display = "block";
  const rect = tip.getBoundingClientRect();
  let left = x - rect.width / 2;
  let top = y - rect.height - 10;

  if (left < 10) left = 10;
  if (left + rect.width > window.innerWidth - 10) {
    left = window.innerWidth - rect.width - 10;
  }
  if (top < 10) {
    top = y + 16;
  }

  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
  tip.classList.add("visible");
}

function hideTooltip() {
  if (tooltipEl) {
    tooltipEl.classList.remove("visible");
    tooltipEl.style.display = "none";
  }
}

/**
 * Monotone cubic spline interpolation for area chart.
 */
function getMonotoneSplinePath(points) {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  if (points.length === 2) {
    return `M ${points[0].x} ${points[0].y} L ${points[1].x} ${points[1].y}`;
  }

  const n = points.length;
  const dx = [];
  const dy = [];
  const m = [];

  for (let i = 0; i < n - 1; i++) {
    dx.push(points[i + 1].x - points[i].x);
    dy.push(points[i + 1].y - points[i].y);
    m.push(dy[i] / dx[i]);
  }

  const tangents = [m[0]];
  for (let i = 1; i < n - 1; i++) {
    if (m[i - 1] * m[i] <= 0) {
      tangents.push(0);
    } else {
      const common = dx[i - 1] + dx[i];
      tangents.push((3 * common) / ((common + dx[i]) / m[i - 1] + (common + dx[i - 1]) / m[i]));
    }
  }
  tangents.push(m[m.length - 1]);

  let path = `M ${points[0].x} ${points[0].y}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const c1x = p0.x + dx[i] / 3;
    const c1y = p0.y + (tangents[i] * dx[i]) / 3;
    const c2x = p1.x - dx[i] / 3;
    const c2y = p1.y - (tangents[i + 1] * dx[i]) / 3;
    path += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }

  return path;
}

/**
 * Area chart for Traffic (daily views or visitors).
 */
export function areaChart(container, daily = [], metric = "views") {
  container.innerHTML = "";
  if (!daily || daily.length === 0) {
    container.innerHTML = `<div class="chart-empty-text">No traffic recorded yet</div>`;
    return;
  }

  const width = container.clientWidth || 600;
  const height = 220;
  const padLeft = 40;
  const padRight = 20;
  const padTop = 20;
  const padBottom = 30;

  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;

  const values = daily.map((d) => Number(d[metric] ?? 0));
  const rawMax = Math.max(...values, 0);
  const yMax = niceMax(rawMax);
  const yMid = yMax / 2;

  // A bar per day shows whole counts honestly; a curve over 365 days reads better as a line.
  const asBars = daily.length <= 90;
  const band = chartW / daily.length;

  const points = daily.map((d, i) => {
    const x = asBars ? padLeft + (i + 0.5) * band : padLeft + (i / Math.max(daily.length - 1, 1)) * chartW;
    const val = Number(d[metric] ?? 0);
    const y = padTop + chartH - (val / yMax) * chartH;
    return { x, y, val, data: d };
  });

  const curvePath = getMonotoneSplinePath(points);
  const baselineY = padTop + chartH;
  const areaPath = `${curvePath} L ${points[points.length - 1].x} ${baselineY} L ${points[0].x} ${baselineY} Z`;

  const total = values.reduce((a, b) => a + b, 0);
  const peak = Math.max(...values);
  const peakItem = daily[values.indexOf(peak)];
  const peakDateStr = peakItem ? fmtDate(peakItem.day) : "";

  const svg = svgEl("svg", {
    viewBox: `0 0 ${width} ${height}`,
    class: "chart-svg area-chart-svg",
    role: "img",
    "aria-label": `Traffic: ${fmtNum(total)} ${metric}, peak ${fmtNum(peak)} on ${peakDateStr}`,
  });

  // Gradient for area fill
  const defs = svgEl("defs");
  const gradId = `area-grad-${Math.random().toString(36).substring(2, 8)}`;
  const grad = svgEl("linearGradient", {
    id: gradId,
    x1: "0",
    y1: "0",
    x2: "0",
    y2: "1",
  });
  grad.appendChild(svgEl("stop", { offset: "0%", "stop-color": "var(--accent-soft)", "stop-opacity": "0.75" }));
  grad.appendChild(svgEl("stop", { offset: "100%", "stop-color": "var(--accent-soft)", "stop-opacity": "0" }));
  defs.appendChild(grad);
  svg.appendChild(defs);

  // Y-gridlines and labels
  const ySteps = [0, yMid, yMax];
  for (const step of ySteps) {
    const y = padTop + chartH - (step / yMax) * chartH;
    const line = svgEl("line", {
      x1: padLeft,
      y1: y,
      x2: width - padRight,
      y2: y,
      stroke: "var(--line)",
      "stroke-width": "1",
      "stroke-dasharray": "3 3",
    });
    svg.appendChild(line);

    const txt = svgEl("text", {
      x: padLeft - 8,
      y: y + 4,
      fill: "var(--ink-3)",
      "font-size": "11",
      "text-anchor": "end",
      "font-family": "Quicksand, sans-serif",
    });
    txt.textContent = fmtNum(step);
    svg.appendChild(txt);
  }

  const barEls = [];
  if (asBars) {
    const barW = Math.max(Math.min(band * 0.7, 18), 2);
    for (const p of points) {
      if (p.val <= 0) {
        barEls.push(null);
        continue;
      }
      const h = Math.max(baselineY - p.y, 2);
      const rect = svgEl("rect", {
        x: (p.x - barW / 2).toFixed(1),
        y: (baselineY - h).toFixed(1),
        width: barW.toFixed(1),
        height: h.toFixed(1),
        rx: Math.min(3, barW / 2),
        fill: "var(--accent)",
        "fill-opacity": "0.8",
      });
      svg.appendChild(rect);
      barEls.push(rect);
    }
  } else {
    svg.appendChild(svgEl("path", { d: areaPath, fill: `url(#${gradId})` }));
    svg.appendChild(
      svgEl("path", {
        d: curvePath,
        fill: "none",
        stroke: "var(--accent)",
        "stroke-width": "2.5",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }),
    );
  }

  // X-axis labels (~5 evenly spaced)
  const xLabelCount = Math.min(5, daily.length);
  const stepIdx = Math.floor((daily.length - 1) / Math.max(xLabelCount - 1, 1));
  const labeledIndices = new Set();
  const last = daily.length - 1;
  for (let i = 0; i < xLabelCount; i++) {
    const idx = Math.min(i * stepIdx, last);
    // Skip labels that would collide with the always-shown last label
    if (last - idx >= stepIdx / 2) labeledIndices.add(idx);
  }
  labeledIndices.add(last);

  for (const idx of labeledIndices) {
    const pt = points[idx];
    const txt = svgEl("text", {
      x: idx === 0 ? padLeft : idx === last ? width - padRight : pt.x,
      y: height - 8,
      fill: "var(--ink-3)",
      "font-size": "11",
      "text-anchor": idx === 0 ? "start" : idx === daily.length - 1 ? "end" : "middle",
      "font-family": "Quicksand, sans-serif",
    });
    txt.textContent = fmtDate(daily[idx].day);
    svg.appendChild(txt);
  }

  // Interactive guide line & hover dot
  const guideLine = svgEl("line", {
    y1: padTop,
    y2: baselineY,
    stroke: "var(--ink-3)",
    "stroke-width": "1",
    "stroke-dasharray": "2 2",
    style: "display: none; pointer-events: none;",
  });
  svg.appendChild(guideLine);

  const hoverDot = svgEl("circle", {
    r: "5",
    fill: "var(--accent)",
    stroke: "#FFFFFF",
    "stroke-width": "2",
    style: "display: none; pointer-events: none;",
  });
  svg.appendChild(hoverDot);

  // Hover detection overlay
  function handlePointer(clientX, clientY) {
    const rect = svg.getBoundingClientRect();
    const svgX = ((clientX - rect.left) / rect.width) * width;
    if (svgX < padLeft - 10 || svgX > width - padRight + 10) {
      guideLine.style.display = "none";
      hoverDot.style.display = "none";
      hideTooltip();
      return;
    }

    // Find nearest point
    let closest = points[0];
    let minDist = Math.abs(points[0].x - svgX);
    for (let i = 1; i < points.length; i++) {
      const d = Math.abs(points[i].x - svgX);
      if (d < minDist) {
        minDist = d;
        closest = points[i];
      }
    }

    guideLine.setAttribute("x1", closest.x);
    guideLine.setAttribute("x2", closest.x);
    guideLine.style.display = "block";

    if (asBars) {
      const hi = points.indexOf(closest);
      barEls.forEach((b, i) => b?.setAttribute("fill-opacity", i === hi ? "1" : "0.8"));
    } else {
      hoverDot.setAttribute("cx", closest.x);
      hoverDot.setAttribute("cy", closest.y);
      hoverDot.style.display = "block";
    }

    const screenX = rect.left + (closest.x / width) * rect.width;
    const screenY = rect.top + (closest.y / height) * rect.height;

    const v = closest.data;
    const tipHtml = `<strong>${fmtDateFull(v.day)}</strong><br>${fmtNum(v.views)} views &middot; ${fmtNum(v.visitors)} visitors`;
    showTooltip(tipHtml, screenX, screenY);
  }

  function clearHover() {
    guideLine.style.display = "none";
    hoverDot.style.display = "none";
    barEls.forEach((b) => b?.setAttribute("fill-opacity", "0.8"));
    hideTooltip();
  }

  svg.addEventListener("mousemove", (e) => handlePointer(e.clientX, e.clientY));
  svg.addEventListener("mouseleave", clearHover);
  svg.addEventListener("touchstart", (e) => {
    if (e.touches.length > 0) {
      handlePointer(e.touches[0].clientX, e.touches[0].clientY);
    }
  }, { passive: true });
  svg.addEventListener("touchmove", (e) => {
    if (e.touches.length > 0) {
      handlePointer(e.touches[0].clientX, e.touches[0].clientY);
    }
  }, { passive: true });
  svg.addEventListener("touchend", clearHover);

  container.appendChild(svg);
}

/**
 * Views by hour of day: 24 columns in one colour, the busiest hour highlighted.
 */
export function hourBars(container, hours = []) {
  container.innerHTML = "";

  const byHour = new Map(hours.map((h) => [Number(h.hour), Number(h.views ?? 0)]));
  const values = Array.from({ length: 24 }, (_, i) => byHour.get(i) ?? 0);
  const peakViews = Math.max(...values);
  const peakHour = values.indexOf(peakViews);
  const total = values.reduce((a, b) => a + b, 0);

  if (total === 0) {
    container.innerHTML = `<div class="chart-empty-text">No visits yet</div>`;
    return;
  }

  const width = container.clientWidth || 320;
  const height = 220;
  const padX = 4;
  const padTop = 44;
  const padBottom = 24;
  const chartW = width - padX * 2;
  const chartH = height - padTop - padBottom;
  const baselineY = padTop + chartH;
  const band = chartW / 24;
  const barW = Math.max(band * 0.62, 2);

  const svg = svgEl("svg", {
    viewBox: `0 0 ${width} ${height}`,
    class: "chart-svg hour-chart-svg",
    role: "img",
    "aria-label": `Views by hour: busiest ${fmtHourRange(peakHour)} with ${fmtNum(peakViews)} views`,
  });

  // Summary line: the answer first, the chart as evidence
  const summary = svgEl("text", {
    x: padX,
    y: 16,
    fill: "var(--ink)",
    "font-size": "15",
    "font-weight": "700",
    "font-family": "Quicksand, sans-serif",
  });
  summary.textContent = `Busiest ${fmtHourRange(peakHour)}`;
  svg.appendChild(summary);

  const sub = svgEl("text", {
    x: padX,
    y: 34,
    fill: "var(--ink-3)",
    "font-size": "11.5",
    "font-family": "Quicksand, sans-serif",
  });
  sub.textContent = `${fmtNum(peakViews)} of ${fmtNum(total)} views`;
  svg.appendChild(sub);

  // Baseline
  svg.appendChild(
    svgEl("line", { x1: padX, y1: baselineY, x2: width - padX, y2: baselineY, stroke: "var(--line)", "stroke-width": "1" }),
  );

  values.forEach((v, i) => {
    const cx = padX + (i + 0.5) * band;
    const isPeak = v === peakViews;
    const h = v > 0 ? Math.max((v / peakViews) * chartH, 3) : 0;

    // Full-height hit area so empty hours still show a tooltip
    const hit = svgEl("rect", {
      x: (padX + i * band).toFixed(1),
      y: padTop,
      width: band.toFixed(1),
      height: chartH,
      fill: "transparent",
      style: "cursor: default;",
    });

    let bar = null;
    if (h > 0) {
      bar = svgEl("rect", {
        x: (cx - barW / 2).toFixed(1),
        y: (baselineY - h).toFixed(1),
        width: barW.toFixed(1),
        height: h.toFixed(1),
        rx: Math.min(2.5, barW / 2),
        fill: "var(--accent)",
        "fill-opacity": isPeak ? "1" : "0.4",
        style: "pointer-events: none;",
      });
      svg.appendChild(bar);
    }

    hit.addEventListener("mouseenter", () => {
      bar?.setAttribute("fill-opacity", "1");
      const rect = hit.getBoundingClientRect();
      showTooltip(
        `<strong>${fmtHourRange(i)}</strong><br>${fmtNum(v)} ${v === 1 ? "view" : "views"}`,
        rect.left + rect.width / 2,
        rect.top + rect.height - (h / chartH) * rect.height, // top of the bar
      );
    });
    hit.addEventListener("mouseleave", () => {
      bar?.setAttribute("fill-opacity", isPeak ? "1" : "0.4");
      hideTooltip();
    });
    svg.appendChild(hit);
  });

  // Hour labels every 6 hours
  for (const hr of [0, 6, 12, 18]) {
    const txt = svgEl("text", {
      x: (padX + (hr + 0.5) * band).toFixed(1),
      y: height - 6,
      fill: "var(--ink-3)",
      "font-size": "11",
      "text-anchor": "middle",
      "font-family": "Quicksand, sans-serif",
    });
    txt.textContent = fmtHour(hr);
    svg.appendChild(txt);
  }

  container.appendChild(svg);
}

/**
 * Bar list component for top pages, sources, countries, browsers.
 */
export function barList(container, items = [], options = {}) {
  container.innerHTML = "";
  const max = options.max ?? 6;
  const valueKey = options.valueKey ?? (items[0] && "count" in items[0] ? "count" : "views");
  const formatName = options.formatName ?? ((x) => x);

  const displayItems = items.slice(0, max);
  if (displayItems.length === 0) {
    container.innerHTML = `<div class="list-empty-text">No data yet</div>`;
    return;
  }

  const maxVal = Math.max(...displayItems.map((d) => Number(d[valueKey] ?? 0)), 1);

  const listEl = document.createElement("div");
  listEl.className = "bar-list";

  for (const item of displayItems) {
    const val = Number(item[valueKey] ?? 0);
    const pct = Math.max((val / maxVal) * 100, 2);
    const row = document.createElement("div");
    row.className = "bar-row";

    const barBg = document.createElement("div");
    barBg.className = "bar-row-bg";
    barBg.style.width = `${pct.toFixed(1)}%`;

    const label = document.createElement("span");
    label.className = "bar-row-label";
    const displayName = formatName(item.name || "Direct / unknown");
    label.textContent = displayName;
    label.title = item.name || "Direct / unknown";

    const valEl = document.createElement("span");
    valEl.className = "bar-row-val";
    valEl.textContent = fmtNum(val);

    row.appendChild(barBg);
    row.appendChild(label);
    row.appendChild(valEl);
    listEl.appendChild(row);
  }

  container.appendChild(listEl);
}

/**
 * Donut chart for devices breakdown.
 */
export function donutChart(container, items = []) {
  container.innerHTML = "";
  if (!items || items.length === 0) {
    container.innerHTML = `<div class="chart-empty-text">No device data yet</div>`;
    return;
  }

  const size = 160;
  const center = size / 2;
  const r = 54;
  const strokeW = 16;
  const circ = 2 * Math.PI * r;

  const total = items.reduce((acc, d) => acc + Number(d.views ?? 0), 0);
  if (total === 0) {
    container.innerHTML = `<div class="chart-empty-text">No device views</div>`;
    return;
  }

  const colors = ["var(--accent)", "#8FA6D6", "#9BC59D", "#F2A65A", "#B7A6D9"];

  const wrap = document.createElement("div");
  wrap.className = "donut-wrapper";

  const svg = svgEl("svg", {
    viewBox: `0 0 ${size} ${size}`,
    class: "chart-svg donut-chart-svg",
    role: "img",
    "aria-label": `Devices: ${items.map((i) => `${i.name} ${fmtPct(Number(i.views), total)}`).join(", ")}`,
  });

  let offset = 0;
  items.forEach((item, idx) => {
    const val = Number(item.views ?? 0);
    const frac = val / total;
    const dashLen = frac * circ;
    const dashSpace = circ - dashLen;

    const ring = svgEl("circle", {
      cx: center,
      cy: center,
      r: r,
      fill: "none",
      stroke: colors[idx % colors.length],
      "stroke-width": strokeW,
      "stroke-dasharray": `${dashLen.toFixed(1)} ${dashSpace.toFixed(1)}`,
      "stroke-dashoffset": (-offset).toFixed(1),
      transform: `rotate(-90 ${center} ${center})`,
      class: "donut-segment",
      style: "cursor: pointer;",
    });

    ring.addEventListener("mouseenter", () => {
      const tipHtml = `<strong>${esc(item.name)}</strong><br>${fmtNum(val)} views (${fmtPct(val, total)})`;
      const rect = ring.getBoundingClientRect();
      showTooltip(tipHtml, rect.left + rect.width / 2, rect.top);
    });

    ring.addEventListener("mouseleave", () => hideTooltip());

    svg.appendChild(ring);
    offset += dashLen;
  });

  wrap.appendChild(svg);

  // Legend
  const legend = document.createElement("div");
  legend.className = "donut-legend";
  items.forEach((item, idx) => {
    const row = document.createElement("div");
    row.className = "legend-item";
    const dot = document.createElement("span");
    dot.className = "legend-dot";
    dot.style.background = colors[idx % colors.length];
    const txt = document.createElement("span");
    txt.className = "legend-label";
    txt.textContent = `${item.name} (${fmtPct(Number(item.views ?? 0), total)})`;
    row.appendChild(dot);
    row.appendChild(txt);
    legend.appendChild(row);
  });

  wrap.appendChild(legend);
  container.appendChild(wrap);
}
