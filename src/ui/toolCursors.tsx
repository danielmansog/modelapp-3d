import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { ToolId } from '../engine/types';
import {
  ArcIcon,
  CircleIcon,
  CutPlaneIcon,
  DimensionIcon,
  EraserIcon,
  LineIcon,
  MoveIcon,
  OffsetIcon,
  ChamferIcon,
  FilletIcon,
  JointIcon,
  OrbitIcon,
  PaintIcon,
  PanIcon,
  PolygonIcon,
  ProtractorIcon,
  PushPullIcon,
  RectangleIcon,
  RevolveIcon,
  RotateIcon,
  ScaleIcon,
  SelectIcon,
  TapeIcon,
  ZoomIcon,
} from './Icons';

/**
 * Cursor layouts:
 *  - 'tip'    : the icon itself points at the click spot (hotspot in icon 24-unit space).
 *  - 'center' : icon centered on the click spot (navigation / move tools).
 *  - 'badge'  : a small crosshair marks the click spot, icon sits at the lower-right.
 */
type CursorSpec =
  | { mode: 'tip'; hotspot: [number, number] }
  | { mode: 'center' }
  | { mode: 'badge' };

const CURSOR_SIZE = 32;

const TOOL_ICONS: Record<ToolId, { icon: React.ReactElement; spec: CursorSpec }> = {
  select: { icon: <SelectIcon size={24} />, spec: { mode: 'tip', hotspot: [7, 4] } },
  eraser: { icon: <EraserIcon size={24} />, spec: { mode: 'tip', hotspot: [5, 20] } },
  line: { icon: <LineIcon size={24} />, spec: { mode: 'tip', hotspot: [5, 19] } },
  paint: { icon: <PaintIcon size={24} />, spec: { mode: 'tip', hotspot: [6, 18] } },
  pan: { icon: <PanIcon size={24} />, spec: { mode: 'center' } },
  orbit: { icon: <OrbitIcon size={24} />, spec: { mode: 'center' } },
  zoom: { icon: <ZoomIcon size={24} />, spec: { mode: 'tip', hotspot: [10.5, 10.5] } },
  move: { icon: <MoveIcon size={24} />, spec: { mode: 'center' } },
  rectangle: { icon: <RectangleIcon size={24} />, spec: { mode: 'badge' } },
  pushpull: { icon: <PushPullIcon size={24} />, spec: { mode: 'badge' } },
  rotate: { icon: <RotateIcon size={24} />, spec: { mode: 'badge' } },
  scale: { icon: <ScaleIcon size={24} />, spec: { mode: 'badge' } },
  tape: { icon: <TapeIcon size={24} />, spec: { mode: 'badge' } },
  circle: { icon: <CircleIcon size={24} />, spec: { mode: 'badge' } },
  protractor: { icon: <ProtractorIcon size={24} />, spec: { mode: 'badge' } },
  arc: { icon: <ArcIcon size={24} />, spec: { mode: 'badge' } },
  offset: { icon: <OffsetIcon size={24} />, spec: { mode: 'badge' } },
  polygon: { icon: <PolygonIcon size={24} />, spec: { mode: 'badge' } },
  dimension: { icon: <DimensionIcon size={24} />, spec: { mode: 'badge' } },
  chamfer: { icon: <ChamferIcon size={24} />, spec: { mode: 'badge' } },
  fillet: { icon: <FilletIcon size={24} />, spec: { mode: 'badge' } },
  revolve: { icon: <RevolveIcon size={24} />, spec: { mode: 'badge' } },
  cut: { icon: <CutPlaneIcon size={24} />, spec: { mode: 'badge' } },
  joint: { icon: <JointIcon size={24} />, spec: { mode: 'badge' } },
};

/** Extracts the inner markup of an icon's <svg> by rendering it into a detached node. */
function iconInnerSvg(icon: React.ReactElement): string {
  const host = document.createElement('div');
  const root = createRoot(host);
  flushSync(() => root.render(icon));
  const svg = host.querySelector('svg');
  const inner = svg ? svg.innerHTML : '';
  root.unmount();
  return inner;
}

// White halo so the cursor stays readable over dark faces and the sky.
const HALO_FILTER =
  '<filter id="h" x="-20%" y="-20%" width="140%" height="140%">' +
  '<feMorphology in="SourceAlpha" operator="dilate" radius="1.2" result="d"/>' +
  '<feFlood flood-color="#ffffff"/><feComposite in2="d" operator="in" result="w"/>' +
  '<feMerge><feMergeNode in="w"/><feMergeNode in="SourceGraphic"/></feMerge></filter>';

function buildCursor(icon: React.ReactElement, spec: CursorSpec, fallback: string): string {
  const inner = iconInnerSvg(icon);
  let body: string;
  let hx: number;
  let hy: number;

  if (spec.mode === 'badge') {
    // Crosshair at (5,5), icon (20px) in the lower-right.
    const s = 20 / 24;
    body =
      '<path d="M5 0V10M0 5H10" stroke="#ffffff" stroke-width="3"/>' +
      '<path d="M5 0V10M0 5H10" stroke="#0F172A" stroke-width="1.2"/>' +
      `<g transform="translate(11 11) scale(${s})" filter="url(#h)">${inner}</g>`;
    hx = 5;
    hy = 5;
  } else {
    const s = 26 / 24;
    const off = (CURSOR_SIZE - 26) / 2;
    body = `<g transform="translate(${off} ${off}) scale(${s})" filter="url(#h)">${inner}</g>`;
    if (spec.mode === 'center') {
      hx = CURSOR_SIZE / 2;
      hy = CURSOR_SIZE / 2;
    } else {
      hx = off + spec.hotspot[0] * s;
      hy = off + spec.hotspot[1] * s;
    }
  }

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CURSOR_SIZE}" height="${CURSOR_SIZE}" ` +
    `viewBox="0 0 ${CURSOR_SIZE} ${CURSOR_SIZE}"><defs>${HALO_FILTER}</defs>${body}</svg>`;
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  return `url("${url}") ${Math.round(hx)} ${Math.round(hy)}, ${fallback}`;
}

let cache: Partial<Record<ToolId, string>> | null = null;

/** CSS `cursor` value showing the icon of the given tool. */
export function getToolCursor(id: ToolId): string {
  if (!cache) {
    cache = {};
    for (const key of Object.keys(TOOL_ICONS) as ToolId[]) {
      const { icon, spec } = TOOL_ICONS[key];
      try {
        cache[key] = buildCursor(icon, spec, key === 'select' ? 'default' : 'crosshair');
      } catch {
        cache[key] = key === 'select' ? 'default' : 'crosshair';
      }
    }
  }
  return cache[id] ?? 'default';
}

// Build eagerly at module load (outside any React render) so flushSync is safe.
if (typeof document !== 'undefined') getToolCursor('select');
