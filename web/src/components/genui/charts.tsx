import { useState } from "react";
import { formatValue, type Format } from "../../lib/format";

type Datum = { label: string; value: number };

const PALETTE = ["#5b5bd6", "#14b8a6", "#f59e0b", "#ec4899", "#0ea5e9", "#84cc16", "#a855f7", "#ef4444"];
export const color = (i: number) => PALETTE[i % PALETTE.length];

function niceMax(n: number): number {
  if (n <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(n));
  const steps = [1, 2, 2.5, 5, 10];
  for (const s of steps) if (n <= s * pow) return s * pow;
  return 10 * pow;
}

export function BarChart({ data, format = "number", orientation = "vertical" }: { data: Datum[]; format?: Format; orientation?: "vertical" | "horizontal" }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = niceMax(Math.max(...data.map((d) => d.value), 0));
  if (orientation === "horizontal") {
    return (
      <div className="hbars">
        {data.map((d, i) => (
          <div className="hbar" key={`${d.label}-${i}`}>
            <span className="hbar-label" title={d.label}>{d.label}</span>
            <span className="hbar-track">
              <span className="hbar-fill" style={{ width: `${(Math.max(d.value, 0) / max) * 100}%`, background: color(0) }} />
            </span>
            <span className="hbar-value">{formatValue(d.value, format, true)}</span>
          </div>
        ))}
      </div>
    );
  }
  const W = 560;
  const H = 220;
  const pad = { l: 48, r: 8, t: 12, b: 34 };
  const bw = (W - pad.l - pad.r) / data.length;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Bar chart">
      {ticks.map((t) => {
        const y = pad.t + (1 - t) * (H - pad.t - pad.b);
        return (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y} y2={y} className="grid" />
            <text x={pad.l - 6} y={y + 4} textAnchor="end" className="axis">{formatValue(max * t, format, true)}</text>
          </g>
        );
      })}
      {data.map((d, i) => {
        const h = (Math.max(d.value, 0) / max) * (H - pad.t - pad.b);
        const x = pad.l + i * bw + bw * 0.18;
        const y = H - pad.b - h;
        return (
          <g key={`${d.label}-${i}`} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <rect x={x} y={y} width={bw * 0.64} height={Math.max(h, 1)} rx={4} fill={color(0)} opacity={hover === null || hover === i ? 1 : 0.45} />
            <text x={x + bw * 0.32} y={H - pad.b + 16} textAnchor="middle" className="axis">
              {d.label.length > 12 ? `${d.label.slice(0, 11)}…` : d.label}
            </text>
            {hover === i && (
              <text x={x + bw * 0.32} y={y - 6} textAnchor="middle" className="value">{formatValue(d.value, format)}</text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function LineChart({ data, format = "number" }: { data: Datum[]; format?: Format }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 560;
  const H = 220;
  const pad = { l: 48, r: 12, t: 14, b: 34 };
  const max = niceMax(Math.max(...data.map((d) => d.value), 0));
  const min = Math.min(0, ...data.map((d) => d.value));
  const sx = (i: number) => pad.l + (i / Math.max(data.length - 1, 1)) * (W - pad.l - pad.r);
  const sy = (v: number) => pad.t + (1 - (v - min) / (max - min || 1)) * (H - pad.t - pad.b);
  const path = data.map((d, i) => `${i ? "L" : "M"}${sx(i)},${sy(d.value)}`).join(" ");
  const area = `${path} L${sx(data.length - 1)},${sy(min)} L${sx(0)},${sy(min)} Z`;
  const every = Math.ceil(data.length / 8);
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Line chart">
      <defs>
        <linearGradient id="lc-fill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color(0)} stopOpacity="0.22" />
          <stop offset="100%" stopColor={color(0)} stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0, 0.5, 1].map((t) => {
        const v = min + (max - min) * t;
        return (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={sy(v)} y2={sy(v)} className="grid" />
            <text x={pad.l - 6} y={sy(v) + 4} textAnchor="end" className="axis">{formatValue(v, format, true)}</text>
          </g>
        );
      })}
      <path d={area} fill="url(#lc-fill)" />
      <path d={path} fill="none" stroke={color(0)} strokeWidth={2.5} strokeLinejoin="round" />
      {data.map((d, i) => (
        <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
          <rect x={sx(i) - 12} y={pad.t} width={24} height={H - pad.t - pad.b} fill="transparent" />
          <circle cx={sx(i)} cy={sy(d.value)} r={hover === i ? 5 : 3} fill="#fff" stroke={color(0)} strokeWidth={2} />
          {i % every === 0 && (
            <text x={sx(i)} y={H - pad.b + 16} textAnchor="middle" className="axis">{d.label}</text>
          )}
          {hover === i && (
            <text x={sx(i)} y={sy(d.value) - 10} textAnchor="middle" className="value">{formatValue(d.value, format)}</text>
          )}
        </g>
      ))}
    </svg>
  );
}

export function DonutChart({ data, format = "number" }: { data: Datum[]; format?: Format }) {
  const [hover, setHover] = useState<number | null>(null);
  const total = data.reduce((s, d) => s + Math.max(d.value, 0), 0) || 1;
  const R = 70;
  const r = 44;
  let angle = -Math.PI / 2;
  const arcs = data.map((d, i) => {
    const frac = Math.max(d.value, 0) / total;
    const a0 = angle;
    const a1 = angle + frac * Math.PI * 2;
    angle = a1;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const p = (rad: number, a: number) => `${90 + rad * Math.cos(a)},${90 + rad * Math.sin(a)}`;
    const d2 =
      frac >= 0.9999
        ? `M${p(R, 0)} A${R},${R} 0 1 1 ${p(R, Math.PI)} A${R},${R} 0 1 1 ${p(R, 0)} M${p(r, 0)} A${r},${r} 0 1 0 ${p(r, Math.PI)} A${r},${r} 0 1 0 ${p(r, 0)}`
        : `M${p(R, a0)} A${R},${R} 0 ${large} 1 ${p(R, a1)} L${p(r, a1)} A${r},${r} 0 ${large} 0 ${p(r, a0)} Z`;
    return { d: d2, i, frac };
  });
  const focus = hover ?? null;
  return (
    <div className="donut">
      <svg viewBox="0 0 180 180" width={180} height={180} role="img" aria-label="Donut chart">
        {arcs.map((a) => (
          <path
            key={a.i}
            d={a.d}
            fill={color(a.i)}
            fillRule="evenodd"
            opacity={focus === null || focus === a.i ? 1 : 0.35}
            onMouseEnter={() => setHover(a.i)}
            onMouseLeave={() => setHover(null)}
          />
        ))}
        <text x={90} y={86} textAnchor="middle" className="donut-total">
          {formatValue(focus === null ? total : data[focus].value, format, true)}
        </text>
        <text x={90} y={104} textAnchor="middle" className="axis">
          {focus === null ? "total" : `${Math.round(arcs[focus].frac * 100)}%`}
        </text>
      </svg>
      <ul className="legend">
        {data.map((d, i) => (
          <li key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <span className="swatch" style={{ background: color(i) }} />
            <span className="legend-label">{d.label}</span>
            <span className="legend-value">{formatValue(d.value, format, true)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Funnel({ stages, format = "number" }: { stages: Datum[]; format?: Format }) {
  const max = Math.max(...stages.map((s) => s.value), 1);
  return (
    <div className="funnel">
      {stages.map((s, i) => (
        <div className="funnel-row" key={`${s.label}-${i}`}>
          <span className="funnel-label">{s.label}</span>
          <span className="funnel-track">
            <span
              className="funnel-bar"
              style={{ width: `${Math.max((s.value / max) * 100, 2)}%`, background: color(i) }}
            />
          </span>
          <span className="funnel-value">{formatValue(s.value, format, true)}</span>
        </div>
      ))}
    </div>
  );
}
