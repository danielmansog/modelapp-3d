import { describe, expect, it } from 'vitest';
import { lineSegmentIntersect3D, viewAlignedAxisNormal } from '../math';

describe('lineSegmentIntersect3D', () => {
  it('corta un segmento que cruza la recta infinita', () => {
    const hit = lineSegmentIntersect3D(
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 2, y: -1, z: 0 },
      { x: 2, y: 1, z: 0 }
    );
    expect(hit).not.toBeNull();
    expect(hit!.point.x).toBeCloseTo(2, 6);
    expect(hit!.point.y).toBeCloseTo(0, 6);
    expect(hit!.lineT).toBeCloseTo(2, 6);
    expect(hit!.segT).toBeCloseTo(0.5, 6);
  });

  it('detecta el cruce en el tramo negativo de la recta', () => {
    const hit = lineSegmentIntersect3D(
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: -3, y: 0, z: -1 },
      { x: -3, y: 0, z: 1 }
    );
    expect(hit).not.toBeNull();
    expect(hit!.point.x).toBeCloseTo(-3, 6);
    expect(hit!.lineT).toBeCloseTo(-3, 6);
  });

  it('no corta si el segmento no alcanza la recta o es paralelo', () => {
    expect(
      lineSegmentIntersect3D(
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        { x: 2, y: 1, z: 0 },
        { x: 3, y: 1, z: 0 }
      )
    ).toBeNull();
    expect(
      lineSegmentIntersect3D(
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        { x: 0, y: 2, z: 0 },
        { x: 5, y: 2, z: 0 }
      )
    ).toBeNull();
  });
});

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
