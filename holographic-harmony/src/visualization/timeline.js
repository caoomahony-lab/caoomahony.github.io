import { groupAdmissions, formatAdmissions } from "../theory/admissions.js";

export class HolographicTimeline {
  constructor(canvas, onSeek) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.onSeek = onSeek;
    this.data = { duration: 1, time: 0, admissions: [] };
    this.resizeObserver = new ResizeObserver(() => this.draw());
    this.resizeObserver.observe(canvas);
    canvas.addEventListener("click", (event) => {
      const rect = canvas.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left - 12) / Math.max(1, rect.width - 24)));
      this.onSeek?.(ratio * this.data.duration);
    });
  }

  update(data) {
    this.data = { ...this.data, ...data };
    this.draw();
  }

  draw() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    const w = rect.width;
    const h = rect.height;
    const y = h * 0.55;
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(170,190,220,.28)";
    ctx.beginPath();
    ctx.moveTo(12, y);
    ctx.lineTo(w - 12, y);
    ctx.stroke();

    const duration = Math.max(0.001, this.data.duration || 1);
    const groups = groupAdmissions(this.data.admissions || []);
    const lanes = [-Infinity, -Infinity];
    for (const group of groups) {
      const admission = group[0];
      const x = 12 + (w - 24) * (admission.firstOnset / duration);
      ctx.strokeStyle = group.some(item => item.persistent) ? "rgba(255,255,255,.85)" : "rgba(108,180,255,.75)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, y - 19);
      ctx.lineTo(x, y + 19);
      ctx.stroke();
      ctx.fillStyle = "rgba(225,235,250,.86)";
      ctx.font = "11px system-ui";
      ctx.textAlign = "center";
      const label = group.map(entry => entry.name).join("+");
      const half = ctx.measureText(label).width / 2;
      const center = Math.min(w - half - 2, Math.max(half + 2, x));
      const lane = lanes.findIndex(end => end < center - half);
      // Closely spaced markers keep their true time. Full labels are also in
      // the Admissions text, so never overprint two labels on narrow screens.
      if (lane >= 0) {
        ctx.fillText(label, center, y - 25 - lane * 13);
        lanes[lane] = center + half + 3;
      }
    }

    this.canvas.setAttribute("aria-label", "Shadow admissions in time order. " +
      formatAdmissions(this.data.admissions || [], false));

    const progressX = 12 + (w - 24) * Math.max(0, Math.min(1, (this.data.time || 0) / duration));
    ctx.strokeStyle = "rgba(255,255,255,.95)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(progressX, 10);
    ctx.lineTo(progressX, h - 10);
    ctx.stroke();
  }

  destroy() {
    this.resizeObserver.disconnect();
  }
}
