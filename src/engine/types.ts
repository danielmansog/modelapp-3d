export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Vec2 {
  x: number;
  y: number;
}

export interface Plane {
  normal: Vec3;
  d: number; // normal . p + d = 0, so signedDist(p) = dot(normal, p) + d
}

export interface Vertex {
  id: string;
  p: Vec3;
}

export interface Edge {
  id: string;
  v1: string;
  v2: string;
  soft?: boolean;
  smooth?: boolean;
  /**
   * Rail of a chamfer/fillet strip (runs along the bevelled edge): id of the bevel operation,
   * shared by all rails of the same bevel (`true` in files saved by older versions).
   */
  bevel?: boolean | string;
}

export interface Face {
  id: string;
  outerLoop: string[]; // vertex IDs in CCW order relative to normal
  holes: string[][];   // each hole is vertex IDs in CW order relative to normal
  normal: Vec3;
  frontMaterial: string;
  backMaterial: string;
}

export interface GuideLine {
  id: string;
  origin: Vec3;
  dir: Vec3;
  finiteEnd?: Vec3; // if present, guide segment with point marker; otherwise infinite construction line
}

export interface Dimension {
  id: string;
  p1: Vec3;
  p2: Vec3;
  offset: Vec3; // direction & distance of dimension line from p1-p2
  text?: string;
}

export interface MaterialDef {
  id: string;
  name: string;
  category: 'Colores' | 'Madera' | 'Piedra y Ladrillo' | 'Metal y Vidrio' | 'Superficies' | 'Personalizado';
  color: string;
  opacity?: number;
  roughness?: number;
  metalness?: number;
  textureType?:
    | 'none'
    | 'brick'
    | 'wood_oak'
    | 'wood_pine'
    | 'concrete'
    | 'tile'
    | 'grass'
    | 'metal'
    | 'roof_tile'
    | 'plaster';
  tileSize?: number; // meters per texture tile
}

export interface EntityGroup {
  id: string;
  name: string;
  edgeIds: string[];
  faceIds: string[];
  guideIds: string[];
  dimensionIds: string[];
  hidden?: boolean;
}

export interface ModelSnapshot {
  version: number;
  units: UnitType;
  vertices: Vertex[];
  edges: Edge[];
  faces: Face[];
  guides: GuideLine[];
  dimensions: Dimension[];
  groups?: EntityGroup[];
  customMaterials?: MaterialDef[];
}

export type UnitType = 'm' | 'cm' | 'mm';

export type ToolId =
  | 'select'
  | 'eraser'
  | 'line'
  | 'rectangle'
  | 'pushpull'
  | 'move'
  | 'rotate'
  | 'scale'
  | 'pan'
  | 'orbit'
  | 'paint'
  | 'tape'
  | 'circle'
  | 'zoom'
  | 'protractor'
  | 'arc'
  | 'offset'
  | 'polygon'
  | 'dimension'
  | 'chamfer'
  | 'fillet'
  | 'revolve';

export type AxisLock = 'x' | 'y' | 'z' | null;

export type InferenceType =
  | 'origin'
  | 'endpoint'
  | 'midpoint'
  | 'intersection'
  | 'on_edge'
  | 'on_face'
  | 'guide'
  | 'axis_x'
  | 'axis_y'
  | 'axis_z'
  | 'perpendicular'
  | 'parallel'
  | 'ground'
  | 'none';

export interface InferenceResult {
  point: Vec3;
  type: InferenceType;
  label: string;
  color: string;
  entityId?: string;
  faceId?: string;
  edgeId?: string;
  normal?: Vec3;
  axisOrigin?: Vec3;
  axisDir?: Vec3;
}

export interface SelectionState {
  edges: Set<string>;
  faces: Set<string>;
  guides: Set<string>;
  dimensions?: Set<string>;
  groups?: Set<string>;
}

export type FaceDisplayMode = 'shaded_textures' | 'shaded' | 'monochrome' | 'wireframe';

export interface ViewStyleState {
  showAxes: boolean;
  showGrid: boolean;
  showShadows: boolean;
  showProfiles: boolean;
  showGuides: boolean;
  xray: boolean;
  faceMode: FaceDisplayMode;
  sunAzimuth: number;   // degrees
  sunElevation: number; // degrees
}

export type StandardView = 'iso' | 'top' | 'front' | 'back' | 'left' | 'right';
