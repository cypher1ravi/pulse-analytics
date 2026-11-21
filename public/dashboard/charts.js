import { esc, fmtNum, fmtPct, fmtDate, fmtDateFull, fmtHour, fmtHourRange, niceMax } from "./format.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const RADIAL_PALETTE = ["#E07A5F", "#F2A65A", "#F6D36B", "#9BC59D", "#8FB8DE", "#B7A6D9"];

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
  const yMid = Math.round(yMax / 2);

  const points = daily.map((d, i) => {
    const x = padLeft + (i / Math.max(daily.length - 1, 1)) * chartW;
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

  // Area path
  const area = svgEl("path", {
    d: areaPath,
    fill: `url(#${gradId})`,
  });
  svg.appendChild(area);

  // Stroke line path
  const line = svgEl("path", {
    d: curvePath,
    fill: "none",
    stroke: "var(--accent)",
    "stroke-width": "2.5",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });
  svg.appendChild(line);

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
      x: pt.x,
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

    hoverDot.setAttribute("cx", closest.x);
    hoverDot.setAttribute("cy", closest.y);
    hoverDot.style.display = "block";

    const screenX = rect.left + (closest.x / width) * rect.width;
    const screenY = rect.top + (closest.y / height) * rect.height;

    const v = closest.data;
    const tipHtml = `<strong>${fmtDateFull(v.day)}</strong><br>${fmtNum(v.views)} views &middot; ${fmtNum(v.visitors)} visitors`;
    showTooltip(tipHtml, screenX, screenY);
  }

  svg.addEventListener("mousemove", (e) => handlePointer(e.clientX, e.clientY));
  svg.addEventListener("mouseleave", () => {
    guideLine.style.display = "none";
    hoverDot.style.display = "none";
    hideTooltip();
  });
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
  svg.addEventListener("touchend", () => {
    guideLine.style.display = "none";
    hoverDot.style.display = "none";
    hideTooltip();
  });

  container.appendChild(svg);
}

/**
 * Radial 24-hour clock chart.
 */
export function radialHours(container, hours = []) {
  container.innerHTML = "";

  const size = 280;
  const center = size / 2;
  const innerR = 58;
  const maxBarLen = 62;

  // Build a complete 24-element array [0..23]
  const hourMap = new Map();
  for (const h of hours) {
    hourMap.set(Number(h.hour), Number(h.views ?? 0));
  }

  const fullHours = [];
  let peakHour = 0;
  let peakViews = 0;
  for (let i = 0; i < 24; i++) {
    const v = hourMap.get(i) ?? 0;
    fullHours.push({ hour: i, views: v });
    if (v > peakViews) {
      peakViews = v;
      peakHour = i;
    }
  }

  const svg = svgEl("svg", {
    viewBox: `0 0 ${size} ${size}`,
    class: "chart-svg radial-chart-svg",
    role: "img",
    "aria-label": `Hourly traffic: peak at ${fmtHour(peakHour)} with ${fmtNum(peakViews)} views`,
  });

  // Center dashed ring
  const centerRing = svgEl("circle", {
    cx: center,
    cy: center,
    r: innerR - 6,
    fill: "none",
    stroke: "var(--line)",
    "stroke-width": "1",
    "stroke-dasharray": "3 3",
  });
  svg.appendChild(centerRing);

  // Center text (peak hour)
  const centerPeakTxt = svgEl("text", {
    x: center,
    y: center - 2,
    "text-anchor": "middle",
    "font-size": "20",
    "font-weight": "700",
    fill: "var(--ink)",
    "font-family": "Quicksand, sans-serif",
  });
  centerPeakTxt.textContent = peakViews > 0 ? fmtHour(peakHour) : "—";
  svg.appendChild(centerPeakTxt);

  const centerSubTxt = svgEl("text", {
    x: center,
    y: center + 16,
    "text-anchor": "middle",
    "font-size": "11",
    "font-weight": "500",
    fill: "var(--ink-3)",
    "font-family": "Quicksand, sans-serif",
  });
  centerSubTxt.textContent = "peak hour";
  svg.appendChild(centerSubTxt);

  // Clock labels at 00, 06, 12, 18
  const clockLabels = [
    { label: "00", angle: -90 },
    { label: "06", angle: 0 },
    { label: "12", angle: 90 },
    { label: "18", angle: 180 },
  ];
  const labelR = innerR + maxBarLen + 14;

  for (const cl of clockLabels) {
    const rad = (cl.angle * Math.PI) / 180;
    const lx = center + labelR * Math.cos(rad);
    const ly = center + labelR * Math.sin(rad) + 4;
    const txt = svgEl("text", {
      x: lx,
      y: ly,
      "text-anchor": "middle",
      "font-size": "11",
      fill: "var(--ink-3)",
      "font-family": "Quicksand, sans-serif",
    });
    txt.textContent = cl.label;
    svg.appendChild(txt);
  }

  // 24 radial bars
  // Angle: hour 0 is top (-90 degrees), hour 6 is right (0 deg), hour 12 is bottom (90 deg), hour 18 is left (180 deg)
  const degStep = 360 / 24; // 15 degrees per hour
  const barStrokeWidth = 7;

  fullHours.forEach((h, i) => {
    const angleDeg = -90 + i * degStep;
    const angleRad = (angleDeg * Math.PI) / 180;

    const ratio = peakViews > 0 ? h.views / peakViews : 0;
    const barLen = Math.max(ratio * maxBarLen, 4);

    const x1 = center + innerR * Math.cos(angleRad);
    const y1 = center + innerR * Math.sin(angleRad);
    const x2 = center + (innerR + barLen) * Math.cos(angleRad);
    const y2 = center + (innerR + barLen) * Math.sin(angleRad);

    const isPeak = h.views > 0 && h.views === peakViews;
    const color = isPeak ? "var(--accent)" : RADIAL_PALETTE[i % RADIAL_PALETTE.length];
    const opacity = isPeak ? "1" : "0.85";

    const bar = svgEl("line", {
      x1: x1.toFixed(1),
      y1: y1.toFixed(1),
      x2: x2.toFixed(1),
      y2: y2.toFixed(1),
      stroke: color,
      "stroke-width": barStrokeWidth,
      "stroke-linecap": "round",
      "stroke-opacity": opacity,
      class: "radial-bar",
      style: "cursor: pointer; transition: stroke-width 0.15s ease;",
    });

    bar.addEventListener("mouseenter", () => {
      bar.setAttribute("stroke-width", String(barStrokeWidth + 2));
      const tipHtml = `<strong>${fmtHourRange(h.hour)}</strong><br>${fmtNum(h.views)} views`;
      const rect = bar.getBoundingClientRect();
      showTooltip(tipHtml, rect.left + rect.width / 2, rect.top);
    });

    bar.addEventListener("mouseleave", () => {
      bar.setAttribute("stroke-width", String(barStrokeWidth));
      hideTooltip();
    });

    svg.appendChild(bar);
  });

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
