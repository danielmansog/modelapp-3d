import { describe, expect, it } from 'vitest';
import { viewAlignedAxisNormal } from '../math';

describe('viewAlignedAxisNormal', () => {
  it('elige el suelo (rojo-verde) mirando desde arriba', () => {
    expect(viewAlignedAxisNormal({ x: -0.3, y: -0.3, z: -0.9 })).toEqual({ x: 0, y: 0, z: 1 });
  });

  it('mantiene +Z mirando desde abajo', () => {
    expect(viewAlignedAxisNormal({ x: 0.1, y: 0.2, z: 0.95 })).toEqual({ x: 0, y: 0, z: 1 });
  });

  it('elige el plano verde-azul mirando a lo largo del eje rojo, con la normal hacia la cámara', () => {
    expect(viewAlignedAxisNormal({ x: -0.8, y: -0.2, z: -0.5 })).toEqual({ x: 1, y: 0, z: 0 });
    expect(viewAlignedAxisNormal({ x: 0.8, y: 0.2, z: -0.5 })).toEqual({ x: -1, y: 0, z: 0 });
  });

  it('elige el plano rojo-azul mirando a lo largo del eje verde', () => {
    expect(viewAlignedAxisNormal({ x: 0.2, y: 0.9, z: -0.3 })).toEqual({ x: 0, y: -1, z: 0 });
  });
});
