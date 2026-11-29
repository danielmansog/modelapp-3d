import { MaterialDef } from './types';

export const DEFAULT_FRONT_MATERIAL_ID = 'default_front';
export const DEFAULT_BACK_MATERIAL_ID = 'default_back';

export const BUILTIN_MATERIALS: MaterialDef[] = [
  // Default SketchUp face materials
  {
    id: 'default_front',
    name: 'Predeterminado (Frente)',
    category: 'Colores',
    color: '#F2F1ED',
    roughness: 0.78,
    textureType: 'none',
  },
  {
    id: 'default_back',
    name: 'Predeterminado (Reverso)',
    category: 'Colores',
    color: '#9BA9B8',
    roughness: 0.85,
    textureType: 'none',
  },

  // Colores arquitectónicos
  { id: 'col_white', name: 'Blanco Puro', category: 'Colores', color: '#FFFFFF', roughness: 0.7 },
  { id: 'col_cream', name: 'Crema Arena', category: 'Colores', color: '#EDE2CE', roughness: 0.75 },
  { id: 'col_gray_light', name: 'Gris Claro', category: 'Colores', color: '#D1D5DB', roughness: 0.75 },
  { id: 'col_gray_dark', name: 'Gris Antracita', category: 'Colores', color: '#3F444B', roughness: 0.7 },
  { id: 'col_terracotta', name: 'Terracota', category: 'Colores', color: '#C6664B', roughness: 0.8 },
  { id: 'col_ochre', name: 'Ocre Solar', category: 'Colores', color: '#D99B38', roughness: 0.75 },
  { id: 'col_sage', name: 'Verde Salvia', category: 'Colores', color: '#7D9B76', roughness: 0.75 },
  { id: 'col_navy', name: 'Azul Marino', category: 'Colores', color: '#2B4C7E', roughness: 0.7 },

  // Madera
  {
    id: 'wood_oak',
    name: 'Roble Natural',
    category: 'Madera',
    color: '#B6895B',
    roughness: 0.65,
    textureType: 'wood_oak',
    tileSize: 1.5,
  },
  {
    id: 'wood_pine',
    name: 'Pino Claro',
    category: 'Madera',
    color: '#D7B382',
    roughness: 0.68,
    textureType: 'wood_pine',
    tileSize: 1.5,
  },
  {
    id: 'wood_walnut',
    name: 'Nogal Oscuro',
    category: 'Madera',
    color: '#6E4930',
    roughness: 0.58,
    textureType: 'wood_oak',
    tileSize: 1.5,
  },

  // Piedra y Ladrillo
  {
    id: 'brick_red',
    name: 'Ladrillo Rojo',
    category: 'Piedra y Ladrillo',
    color: '#A84E3B',
    roughness: 0.88,
    textureType: 'brick',
    tileSize: 1.2,
  },
  {
    id: 'concrete_raw',
    name: 'Hormigón Visto',
    category: 'Piedra y Ladrillo',
    color: '#A7A9AC',
    roughness: 0.9,
    textureType: 'concrete',
    tileSize: 2.0,
  },
  {
    id: 'tile_ceramic',
    name: 'Baldosa Cerámica',
    category: 'Piedra y Ladrillo',
    color: '#E5DFD5',
    roughness: 0.45,
    textureType: 'tile',
    tileSize: 1.2,
  },
  {
    id: 'roof_clay',
    name: 'Teja Cerámica',
    category: 'Piedra y Ladrillo',
    color: '#B45339',
    roughness: 0.82,
    textureType: 'roof_tile',
    tileSize: 1.0,
  },

  // Metal y Vidrio
  {
    id: 'glass_clear',
    name: 'Vidrio Arquitectónico',
    category: 'Metal y Vidrio',
    color: '#8CD3E8',
    opacity: 0.42,
    roughness: 0.1,
    metalness: 0.1,
    textureType: 'none',
  },
  {
    id: 'glass_tinted',
    name: 'Vidrio Ahumado',
    category: 'Metal y Vidrio',
    color: '#4B636E',
    opacity: 0.55,
    roughness: 0.12,
    metalness: 0.15,
    textureType: 'none',
  },
  {
    id: 'metal_steel',
    name: 'Acero Cepillado',
    category: 'Metal y Vidrio',
    color: '#9AA3AB',
    roughness: 0.35,
    metalness: 0.78,
    textureType: 'metal',
    tileSize: 1.0,
  },
  {
    id: 'metal_black',
    name: 'Aluminio Negro',
    category: 'Metal y Vidrio',
    color: '#2A2E33',
    roughness: 0.4,
    metalness: 0.7,
    textureType: 'none',
  },

  // Superficies
  {
    id: 'surf_grass',
    name: 'Césped',
    category: 'Superficies',
    color: '#5B8C42',
    roughness: 0.95,
    textureType: 'grass',
    tileSize: 2.0,
  },
  {
    id: 'surf_plaster',
    name: 'Estuco Blanco',
    category: 'Superficies',
    color: '#F4F1EA',
    roughness: 0.88,
    textureType: 'plaster',
    tileSize: 1.5,
  },
];

export function getMaterialDef(
  id: string,
  customMaterials?: Map<string, MaterialDef>
): MaterialDef {
  if (customMaterials?.has(id)) {
    return customMaterials.get(id)!;
  }
  return (
    BUILTIN_MATERIALS.find((m) => m.id === id) ||
    BUILTIN_MATERIALS[0]
  );
}
