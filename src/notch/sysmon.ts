import { invoke } from "@tauri-apps/api/core";
import gsap from "gsap";

interface SystemMetrics {
  cpu_usage: number;
  cpu_cores: number;
  cpu_name: string;
  ram_used_gb: number;
  ram_total_gb: number;
  ram_percent: number;
  gpu_temp_c: number | null;
  net_rx_kbps: number;
  net_tx_kbps: number;
  battery_percent: number | null;
  battery_charging: boolean;
  battery_health: string;
  disk_used_gb: number;
  disk_total_gb: number;
  disk_percent: number;
  uptime_secs: number;
  process_count: number;
}

type MetricId = "cpu" | "ram" | "gpu" | "net" | "battery" | "disk" | "uptime" | "procs";

interface MetricDef {
  id: MetricId;
  label: string;
  color: string;
  icon: string;
}

const METRICS: MetricDef[] = [
  {
    id: "cpu",
    label: "CPU",
    color: "#ffffff",
    icon: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M9 2.5a1 1 0 0 1 1 1V5h4V3.5a1 1 0 1 1 2 0V5h.5A2.5 2.5 0 0 1 19 7.5V8h1.5a1 1 0 1 1 0 2H19v4h1.5a1 1 0 1 1 0 2H19v.5a2.5 2.5 0 0 1-2.5 2.5H16v1.5a1 1 0 1 1-2 0V19h-4v1.5a1 1 0 1 1-2 0V19h-.5A2.5 2.5 0 0 1 5 16.5V16H3.5a1 1 0 1 1 0-2H5v-4H3.5a1 1 0 1 1 0-2H5v-.5A2.5 2.5 0 0 1 7.5 5H8V3.5a1 1 0 0 1 1-1Zm.5 6.5a.5.5 0 0 0-.5.5v5a.5.5 0 0 0 .5.5h5a.5.5 0 0 0 .5-.5v-5a.5.5 0 0 0-.5-.5h-5Z"/></svg>`,
  },
  {
    id: "ram",
    label: "RAM",
    color: "#ffffff",
    icon: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4.5 6A2.5 2.5 0 0 0 2 8.5v5A2.5 2.5 0 0 0 4.5 16H6v2a1 1 0 1 0 2 0v-2h2v2a1 1 0 1 0 2 0v-2h2v2a1 1 0 1 0 2 0v-2h1.5a2.5 2.5 0 0 0 2.5-2.5v-5A2.5 2.5 0 0 0 17.5 6h-13ZM6.5 9.5a1 1 0 0 1 1 1v1a1 1 0 1 1-2 0v-1a1 1 0 0 1 1-1Zm5.5 0a1 1 0 0 1 1 1v1a1 1 0 1 1-2 0v-1a1 1 0 0 1 1-1Zm4.5 1a1 1 0 1 1 2 0v1a1 1 0 1 1-2 0v-1Z"/></svg>`,
  },
  {
    id: "gpu",
    label: "GPU",
    color: "#ffffff",
    icon: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a3 3 0 0 0-3 3v8.35a4.5 4.5 0 1 0 6 0V5a3 3 0 0 0-3-3Zm0 17a2 2 0 0 1-1-3.73V9a1 1 0 1 1 2 0v6.27A2 2 0 0 1 12 19Z"/></svg>`,
  },
  {
    id: "net",
    label: "Network",
    color: "#ffffff",
    icon: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8.2 4.3a1 1 0 0 1 1.4 0l3.5 3.5a1 1 0 0 1-1.4 1.4L10 7.5V17a1 1 0 1 1-2 0V7.5L6.3 9.2a1 1 0 0 1-1.4-1.4l3.3-3.5Zm7.6 15.4a1 1 0 0 1-1.4 0l-3.5-3.5a1 1 0 1 1 1.4-1.4l1.7 1.7V7a1 1 0 1 1 2 0v9.5l1.7-1.7a1 1 0 1 1 1.4 1.4l-3.3 3.5Z"/></svg>`,
  },
  {
    id: "battery",
    label: "Battery",
    color: "#ffffff",
    icon: `<svg viewBox="0 0 24 24" fill="none"><rect x="2.5" y="7" width="16.5" height="10" rx="2.8" stroke="currentColor" stroke-width="1.8"/><rect x="4.8" y="9.3" width="11.9" height="5.4" rx="1.2" fill="currentColor"/><path d="M20.8 10.4v3.2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
  },
  {
    id: "disk",
    label: "Disk",
    color: "#ffffff",
    icon: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6.5 3A3.5 3.5 0 0 0 3 6.5v11A3.5 3.5 0 0 0 6.5 21h11a3.5 3.5 0 0 0 3.5-3.5v-11A3.5 3.5 0 0 0 17.5 3h-11ZM12 7a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm0 2.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Zm-4 7.5h8a1 1 0 1 1 0 2H8a1 1 0 1 1 0-2Z"/></svg>`,
  },
  {
    id: "uptime",
    label: "Uptime",
    color: "#ffffff",
    icon: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.5a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19Zm1 4.5v4.6l3.2 1.9a1 1 0 1 1-1 1.7l-3.7-2.2A1 1 0 0 1 11 12V7a1 1 0 1 1 2 0Z"/></svg>`,
  },
  {
    id: "procs",
    label: "Processes",
    color: "#ffffff",
    icon: `<svg viewBox="0 0 24 24" fill="currentColor"><rect x="3" y="3" width="8" height="8" rx="2.5"/><rect x="13" y="3" width="8" height="8" rx="2.5"/><rect x="3" y="13" width="8" height="8" rx="2.5"/><rect x="13" y="13" width="8" height="8" rx="2.5"/></svg>`,
  },
];

const RING_R = 20;
const RING_C = 2 * Math.PI * RING_R;

let pollTimer = 0;
let lastMetrics: SystemMetrics | null = null;
let selectedId: MetricId | null = null;
let isBound = false;

function formatSpeed(kbps: number): string {
  if (kbps >= 1024) return `${(kbps / 1024).toFixed(1)} MB/s`;
  return `${Math.round(kbps)} KB/s`;
}

function getMetricDisplay(id: MetricId, m: SystemMetrics): { pct: number; valueText: string; title: string; subtitle: string; details: string[] } {
  switch (id) {
    case "cpu":
      return {
        pct: Math.min(100, Math.max(0, m.cpu_usage)),
        valueText: `${Math.round(m.cpu_usage)}%`,
        title: "CPU Usage",
        subtitle: m.cpu_name || "Processor",
        details: [
          `Load: ${m.cpu_usage.toFixed(1)}%`,
          `Logical Cores: ${m.cpu_cores}`,
          m.cpu_usage > 80 ? "Status: High load" : m.cpu_usage > 45 ? "Status: Moderate" : "Status: Normal",
        ],
      };
    case "ram":
      return {
        pct: Math.min(100, Math.max(0, m.ram_percent)),
        valueText: `${Math.round(m.ram_percent)}%`,
        title: "Memory (RAM)",
        subtitle: `${m.ram_used_gb.toFixed(1)} / ${m.ram_total_gb.toFixed(1)} GB`,
        details: [
          `Used: ${m.ram_used_gb.toFixed(2)} GB (${m.ram_percent.toFixed(1)}%)`,
          `Available: ${(m.ram_total_gb - m.ram_used_gb).toFixed(2)} GB`,
          `Total Installed: ${m.ram_total_gb.toFixed(1)} GB`,
        ],
      };
    case "gpu": {
      const t = m.gpu_temp_c;
      const pct = t !== null ? Math.min(100, Math.max(0, ((t - 25) / 75) * 100)) : 0;
      return {
        pct,
        valueText: t !== null ? `${Math.round(t)}°C` : "N/A",
        title: "GPU Temperature",
        subtitle: t !== null ? (t > 80 ? "Thermal Throttling Risk" : t > 65 ? "Warm (Under Load)" : "Cool & Optimal") : "Sensor Unavailable",
        details: [
          `Core Temp: ${t !== null ? `${t.toFixed(1)} °C` : "Not detected"}`,
          `Safe Range: 35°C – 80°C`,
          `Source: Hardware Sensor / NVML`,
        ],
      };
    }
    case "net": {
      const total = m.net_rx_kbps + m.net_tx_kbps;
      const pct = Math.min(100, Math.max(4, Math.log10(total + 1) * 25));
      return {
        pct: total < 1 ? 2 : pct,
        valueText: formatSpeed(total),
        title: "Network Speed",
        subtitle: `↓ ${formatSpeed(m.net_rx_kbps)} · ↑ ${formatSpeed(m.net_tx_kbps)}`,
        details: [
          `Download (RX): ${formatSpeed(m.net_rx_kbps)}`,
          `Upload (TX): ${formatSpeed(m.net_tx_kbps)}`,
          `Combined: ${formatSpeed(total)}`,
        ],
      };
    }
    case "battery": {
      const pct = m.battery_percent ?? 100;
      return {
        pct,
        valueText: m.battery_percent !== null ? `${pct}%` : "AC",
        title: "Battery Health",
        subtitle: `${m.battery_health}${m.battery_charging ? " · Charging" : " · On Battery"}`,
        details: [
          `Charge Level: ${m.battery_percent !== null ? `${pct}%` : "Desktop / AC Power"}`,
          `Health Status: ${m.battery_health}`,
          `Power Source: ${m.battery_charging ? "AC Adapter" : "Battery"}`,
        ],
      };
    }
    case "disk":
      return {
        pct: Math.min(100, Math.max(0, m.disk_percent)),
        valueText: `${Math.round(m.disk_percent)}%`,
        title: "Disk Usage",
        subtitle: `${m.disk_used_gb.toFixed(0)} / ${m.disk_total_gb.toFixed(0)} GB`,
        details: [
          `Used Space: ${m.disk_used_gb.toFixed(1)} GB (${m.disk_percent.toFixed(1)}%)`,
          `Free Space: ${(m.disk_total_gb - m.disk_used_gb).toFixed(1)} GB`,
          `Total Capacity: ${m.disk_total_gb.toFixed(1)} GB`,
        ],
      };
    case "uptime": {
      const h = Math.floor(m.uptime_secs / 3600);
      const min = Math.floor((m.uptime_secs % 3600) / 60);
      const d = Math.floor(h / 24);
      const remH = h % 24;
      const valueText = d > 0 ? `${d}d ${remH}h` : `${h}h ${min}m`;
      const pct = Math.min(100, Math.max(8, (h / 24) * 100));
      return {
        pct,
        valueText,
        title: "System Uptime",
        subtitle: d > 0 ? `${d} days, ${remH} hrs, ${min} mins` : `${h} hrs, ${min} mins`,
        details: [
          `Active Time: ${valueText}`,
          `Total Seconds: ${m.uptime_secs.toLocaleString()}s`,
          `Session: Running smoothly`,
        ],
      };
    }
    case "procs": {
      const pct = Math.min(100, Math.max(10, (m.process_count / 400) * 100));
      return {
        pct,
        valueText: `${m.process_count}`,
        title: "Active Processes",
        subtitle: `${m.process_count} running tasks`,
        details: [
          `Total Processes: ${m.process_count}`,
          `CPU Load: ${m.cpu_usage.toFixed(1)}%`,
          `RAM Used: ${m.ram_used_gb.toFixed(1)} GB`,
        ],
      };
    }
  }
}

function renderGrid() {
  const grid = document.getElementById("sysmon-grid");
  if (!grid) return;
  grid.innerHTML = METRICS.map((m) => `
    <button class="sysmon-card" type="button" data-metric="${m.id}" style="--ring-color: ${m.color}">
      <div class="sysmon-ring-wrap">
        <svg class="sysmon-ring" viewBox="0 0 48 48" aria-hidden="true">
          <circle class="sysmon-ring-bg" cx="24" cy="24" r="${RING_R}" />
          <circle class="sysmon-ring-fg" cx="24" cy="24" r="${RING_R}" stroke-dasharray="${RING_C}" stroke-dashoffset="${RING_C}" />
        </svg>
        <span class="sysmon-icon">${m.icon}</span>
      </div>
      <div class="sysmon-meta">
        <span class="sysmon-val" data-val="${m.id}">--</span>
        <span class="sysmon-lbl">${m.label}</span>
      </div>
    </button>
  `).join("");

  grid.querySelectorAll<HTMLButtonElement>(".sysmon-card").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.metric as MetricId;
      if (id) openDetail(id);
    });
  });
}

function updateValues(m: SystemMetrics) {
  lastMetrics = m;
  for (const def of METRICS) {
    const info = getMetricDisplay(def.id, m);
    const valEl = document.querySelector<HTMLElement>(`[data-val="${def.id}"]`);
    if (valEl) valEl.textContent = info.valueText;

    const card = document.querySelector<HTMLElement>(`.sysmon-card[data-metric="${def.id}"]`);
    const fg = card?.querySelector<SVGCircleElement>(".sysmon-ring-fg");
    if (fg) {
      const offset = RING_C * (1 - info.pct / 100);
      gsap.to(fg, { strokeDashoffset: offset, duration: 0.65, ease: "power2.out" });
    }
  }

  if (selectedId) {
    updateDetailContent(selectedId, m);
  }
}

function updateDetailContent(id: MetricId, m: SystemMetrics) {
  const def = METRICS.find((x) => x.id === id);
  if (!def) return;
  const info = getMetricDisplay(id, m);

  const detail = document.getElementById("sysmon-detail");
  if (!detail) return;
  detail.style.setProperty("--ring-color", def.color);

  const fg = detail.querySelector<SVGCircleElement>(".sysmon-detail-ring-fg");
  if (fg) {
    const offset = RING_C * (1 - info.pct / 100);
    gsap.to(fg, { strokeDashoffset: offset, duration: 0.7, ease: "power3.out" });
  }

  const valEl = detail.querySelector<HTMLElement>(".sysmon-detail-val");
  if (valEl) valEl.textContent = info.valueText;
  const titleEl = detail.querySelector<HTMLElement>(".sysmon-detail-title");
  if (titleEl) titleEl.textContent = info.title;
  const subEl = detail.querySelector<HTMLElement>(".sysmon-detail-sub");
  if (subEl) subEl.textContent = info.subtitle;
  const listEl = detail.querySelector<HTMLElement>(".sysmon-detail-list");
  if (listEl) {
    listEl.innerHTML = info.details.map((d) => `<li>${d}</li>`).join("");
  }
}

function openDetail(id: MetricId) {
  const grid = document.getElementById("sysmon-grid");
  const detail = document.getElementById("sysmon-detail");
  const def = METRICS.find((x) => x.id === id);
  if (!grid || !detail || !def) return;

  selectedId = id;
  const iconEl = detail.querySelector<HTMLElement>(".sysmon-detail-icon");
  if (iconEl) iconEl.innerHTML = def.icon;

  if (lastMetrics) {
    updateDetailContent(id, lastMetrics);
  }

  detail.hidden = false;
  const left = detail.querySelector<HTMLElement>(".sysmon-detail-left");
  const right = detail.querySelector<HTMLElement>(".sysmon-detail-right");

  gsap.killTweensOf([grid, detail, left, right]);
  gsap.to(grid, {
    opacity: 0,
    filter: "blur(10px)",
    duration: 0.28,
    ease: "power2.in",
    onComplete: () => {
      grid.style.pointerEvents = "none";
    },
  });

  gsap.fromTo(
    detail,
    { opacity: 0 },
    { opacity: 1, duration: 0.25, ease: "power2.out" }
  );
  if (left) {
    const srcRing = grid.querySelector<HTMLElement>(`.sysmon-card[data-metric="${id}"] .sysmon-ring-wrap`);
    const dstRing = left.querySelector<HTMLElement>(".sysmon-detail-ring-wrap");
    let dx = 0;
    let dy = 0;
    let startScale = 40 / 72;
    if (srcRing && dstRing) {
      const s = srcRing.getBoundingClientRect();
      const d = dstRing.getBoundingClientRect();
      dx = (s.left + s.width / 2) - (d.left + d.width / 2);
      dy = (s.top + s.height / 2) - (d.top + d.height / 2);
      if (d.width > 0) startScale = s.width / d.width;
    }
    gsap.fromTo(
      left,
      { x: dx, y: dy, scale: startScale, opacity: 1 },
      { x: 0, y: 0, scale: 1, opacity: 1, duration: 0.36, ease: "power3.out" }
    );
  }
  if (right) {
    gsap.fromTo(
      right,
      { x: 24, filter: "blur(10px)", opacity: 0 },
      { x: 0, filter: "blur(0px)", opacity: 1, duration: 0.38, delay: 0.06, ease: "power3.out" }
    );
  }
}

function closeDetail() {
  const grid = document.getElementById("sysmon-grid");
  const detail = document.getElementById("sysmon-detail");
  if (!grid || !detail) return;

  const prevId = selectedId;
  selectedId = null;

  const left = detail.querySelector<HTMLElement>(".sysmon-detail-left");
  const right = detail.querySelector<HTMLElement>(".sysmon-detail-right");
  gsap.killTweensOf([grid, detail, left, right]);

  let dx = 0;
  let dy = 0;
  let endScale = 40 / 72;
  if (prevId && left) {
    const srcRing = grid.querySelector<HTMLElement>(`.sysmon-card[data-metric="${prevId}"] .sysmon-ring-wrap`);
    const dstRing = left.querySelector<HTMLElement>(".sysmon-detail-ring-wrap");
    if (srcRing && dstRing) {
      const s = srcRing.getBoundingClientRect();
      const d = dstRing.getBoundingClientRect();
      dx = (s.left + s.width / 2) - (d.left + d.width / 2);
      dy = (s.top + s.height / 2) - (d.top + d.height / 2);
      if (d.width > 0) endScale = s.width / d.width;
    }
  }

  if (right) {
    gsap.to(right, {
      x: 24,
      filter: "blur(10px)",
      opacity: 0,
      duration: 0.24,
      ease: "power2.in",
    });
  }
  if (left) {
    gsap.to(left, {
      x: dx,
      y: dy,
      scale: endScale,
      opacity: 0,
      duration: 0.34,
      ease: "power3.inOut",
    });
  }

  gsap.to(detail, {
    opacity: 0,
    duration: 0.34,
    ease: "power2.in",
    onComplete: () => {
      detail.hidden = true;
      if (left) gsap.set(left, { clearProps: "all" });
      if (right) gsap.set(right, { clearProps: "all" });
    },
  });

  grid.style.pointerEvents = "auto";
  gsap.to(grid, {
    opacity: 1,
    filter: "blur(0px)",
    duration: 0.34,
    delay: 0.08,
    ease: "power2.out",
  });
}

async function refreshSysmon() {
  try {
    const m = await invoke<SystemMetrics>("get_system_metrics");
    updateValues(m);
  } catch {
    // ignore transient poll errors
  }
}

export function startSysmonPolling() {
  void refreshSysmon();
  if (pollTimer) window.clearInterval(pollTimer);
  pollTimer = window.setInterval(() => void refreshSysmon(), 2000);
}

export function stopSysmonPolling() {
  if (pollTimer) {
    window.clearInterval(pollTimer);
    pollTimer = 0;
  }
}

export function bindSysmon() {
  if (isBound) return;
  isBound = true;
  renderGrid();

  const backBtn = document.getElementById("sysmon-back");
  backBtn?.addEventListener("click", closeDetail);

  const leftRing = document.querySelector<HTMLElement>(".sysmon-detail-left");
  leftRing?.addEventListener("click", closeDetail);
}
