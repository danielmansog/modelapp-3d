import * as THREE from 'three';
import { MaterialDef } from '../engine/types';

const textureCache = new Map<string, THREE.CanvasTexture>();

function createProceduralCanvasTexture(def: MaterialDef): THREE.CanvasTexture | null {
  if (!def.textureType || def.textureType === 'none') return null;

  const key = `${def.id}_${def.color}_${def.textureType}`;
  if (textureCache.has(key)) return textureCache.get(key)!;

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = def.color;
  ctx.fillRect(0, 0, size, size);

  switch (def.textureType) {
    case 'brick': {
      ctx.fillStyle = '#D5CFC7';
      const rows = 8;
      const rowH = size / rows;
      const brickW = size / 4;
      for (let r = 0; r < rows; r++) {
        const y = r * rowH;
        ctx.fillRect(0, y, size, 3);
        const offset = (r % 2) * (brickW / 2);
        for (let c = 0; c < 5; c++) {
          const x = (c * brickW + offset) % size;
          ctx.fillRect(x, y, 3, rowH);
          // Subtle color variation per brick
          ctx.fillStyle = (r + c) % 3 === 0 ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.05)';
          ctx.fillRect(x + 3, y + 3, brickW - 3, rowH - 3);
          ctx.fillStyle = '#D5CFC7';
        }
      }
      break;
    }
    case 'wood_oak':
    case 'wood_pine': {
      ctx.strokeStyle = def.textureType === 'wood_oak' ? 'rgba(60,30,10,0.18)' : 'rgba(120,75,30,0.14)';
      for (let i = 0; i < 42; i++) {
        ctx.lineWidth = 1 + (i % 3);
        ctx.beginPath();
        const baseY = (i / 42) * size;
        ctx.moveTo(0, baseY);
        for (let x = 0; x <= size; x += 16) {
          ctx.lineTo(x, baseY + Math.sin(x * 0.04 + i) * 3);
        }
        ctx.stroke();
      }
      // Plank lines
      ctx.fillStyle = 'rgba(0,0,0,0.18)';
      ctx.fillRect(0, 0, size, 2);
      ctx.fillRect(0, size / 2, size, 2);
      break;
    }
    case 'concrete':
    case 'plaster': {
      const count = def.textureType === 'concrete' ? 900 : 450;
      for (let i = 0; i < count; i++) {
        const x = (Math.sin(i * 12.9898) * 43758.5453) % 1;
        const y = (Math.sin(i * 78.233) * 43758.5453) % 1;
        const px = Math.abs(x) * size;
        const py = Math.abs(y) * size;
        ctx.fillStyle = i % 2 === 0 ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.06)';
        ctx.fillRect(px, py, 3, 3);
      }
      if (def.textureType === 'concrete') {
        ctx.strokeStyle = 'rgba(0,0,0,0.12)';
        ctx.lineWidth = 2;
        ctx.strokeRect(1, 1, size - 2, size - 2);
      }
      break;
    }
    case 'tile': {
      ctx.fillStyle = 'rgba(0,0,0,0.16)';
      const step = size / 4;
      for (let i = 0; i < 4; i++) {
        ctx.fillRect(i * step, 0, 2, size);
        ctx.fillRect(0, i * step, size, 2);
      }
      break;
    }
    case 'roof_tile': {
      const cols = 6;
      const rows = 6;
      const cw = size / cols;
      const rh = size / rows;
      for (let r = 0; r < rows; r++) {
        ctx.fillStyle = 'rgba(0,0,0,0.2)';
        ctx.fillRect(0, r * rh, size, 3);
        for (let c = 0; c < cols; c++) {
          ctx.fillStyle = c % 2 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)';
          ctx.fillRect(c * cw, r * rh + 3, cw * 0.5, rh - 3);
        }
      }
      break;
    }
    case 'grass': {
      for (let i = 0; i < 1200; i++) {
        const px = Math.abs((Math.sin(i * 19.13) * 14321.7) % 1) * size;
        const py = Math.abs((Math.sin(i * 47.71) * 29831.3) % 1) * size;
        ctx.fillStyle = i % 3 === 0 ? 'rgba(30,70,20,0.22)' : 'rgba(160,210,110,0.16)';
        ctx.fillRect(px, py, 2, 4);
      }
      break;
    }
    case 'metal': {
      for (let y = 0; y < size; y += 2) {
        ctx.fillStyle = y % 4 === 0 ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.05)';
        ctx.fillRect(0, y, size, 1);
      }
      break;
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  textureCache.set(key, tex);
  return tex;
}

export function createThreeMaterial(
  def: MaterialDef,
  options: {
    showTextures: boolean;
    monochrome: boolean;
    xray: boolean;
    isBackFace?: boolean;
  }
): THREE.MeshStandardMaterial {
  let colorHex = def.color;
  if (options.monochrome) {
    colorHex = options.isBackFace ? '#9BA9B8' : '#F2F1ED';
  }

  const tex =
    options.showTextures && !options.monochrome
      ? createProceduralCanvasTexture(def)
      : null;

  const baseOpacity = def.opacity ?? 1;
  const opacity = options.xray ? Math.min(baseOpacity, 0.4) : baseOpacity;
  const transparent = opacity < 0.99;

  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(tex ? '#FFFFFF' : colorHex),
    map: tex || null,
    roughness: def.roughness ?? 0.78,
    metalness: def.metalness ?? 0.04,
    transparent,
    opacity,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    depthWrite: !transparent,
  });
}
