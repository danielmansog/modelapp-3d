import * as THREE from 'three';
import { StandardView, Vec3 } from '../engine/types';
import { CameraProjectionAdapter } from '../engine/inference';
import { ScreenProjector } from '../engine/screenCache';

export class CameraController implements CameraProjectionAdapter {
  perspectiveCamera: THREE.PerspectiveCamera;
  orthographicCamera: THREE.OrthographicCamera;
  isPerspective = true;

  target = new THREE.Vector3(1.2, 2.5, 1.0);
  distance = 14.1;
  // Spherical angles in Z-up: theta = azimuth around Z, phi = polar angle from +Z
  theta = -1.35; // looking from (+X, -Y) quadrant so +X is down-right and +Y is up-right
  phi = 1.37;    // ~78.5 deg from +Z (low architectural horizon just like SketchUp's default view)

  private aspect = 16 / 9;

  /** Closest the camera may get to its target (model units = meters → 0.2 mm). */
  static readonly MIN_DISTANCE = 0.0002;
  /** Reference distance at which dashed patterns use their nominal size. */
  static readonly DEFAULT_DISTANCE = 14.1;

  /** World-size multiplier so dashed lines keep a constant on-screen pattern. */
  get dashScale(): number {
    return this.distance / CameraController.DEFAULT_DISTANCE;
  }

  constructor(width: number, height: number) {
    this.aspect = Math.max(0.1, width / Math.max(1, height));
    this.perspectiveCamera = new THREE.PerspectiveCamera(35, this.aspect, 0.05, 5000);
    this.perspectiveCamera.up.set(0, 0, 1);

    const frustum = this.orthoFrustumHeight();
    this.orthographicCamera = new THREE.OrthographicCamera(
      (-frustum * this.aspect) / 2,
      (frustum * this.aspect) / 2,
      frustum / 2,
      -frustum / 2,
      -2000,
      5000
    );
    this.orthographicCamera.up.set(0, 0, 1);

    this.updateCameras();
  }

  get activeCamera(): THREE.PerspectiveCamera | THREE.OrthographicCamera {
    return this.isPerspective ? this.perspectiveCamera : this.orthographicCamera;
  }

  private orthoFrustumHeight(): number {
    return 2 * this.distance * Math.tan(THREE.MathUtils.degToRad(35 / 2));
  }

  resize(width: number, height: number): void {
    this.aspect = Math.max(0.1, width / Math.max(1, height));
    this.perspectiveCamera.aspect = this.aspect;
    this.perspectiveCamera.updateProjectionMatrix();
    this.updateOrthoFrustum();
  }

  private updateOrthoFrustum(): void {
    const h = this.orthoFrustumHeight();
    const w = h * this.aspect;
    this.orthographicCamera.left = -w / 2;
    this.orthographicCamera.right = w / 2;
    this.orthographicCamera.top = h / 2;
    this.orthographicCamera.bottom = -h / 2;
    this.orthographicCamera.updateProjectionMatrix();
  }

  setPerspective(persp: boolean): void {
    this.isPerspective = persp;
    this.updateCameras();
  }

  /** Near/far clip planes scale with zoom so tiny (mm) parts aren't clipped and keep depth precision. */
  private updateClipPlanes(): void {
    const d = this.distance;
    const near = Math.min(0.05, Math.max(1e-6, d * 0.002));
    const far = Math.min(5000, Math.max(20, d * 600));
    const p = this.perspectiveCamera;
    if (p.near !== near || p.far !== far) {
      p.near = near;
      p.far = far;
      p.updateProjectionMatrix();
    }
    const o = this.orthographicCamera;
    o.near = -Math.min(2000, Math.max(10, d * 200));
    o.far = Math.min(5000, Math.max(20, d * 600));
  }

  updateCameras(): void {
    this.updateClipPlanes();
    const sinPhi = Math.sin(this.phi);
    const cosPhi = Math.cos(this.phi);
    const x = this.target.x + this.distance * sinPhi * Math.cos(this.theta);
    const y = this.target.y + this.distance * sinPhi * Math.sin(this.theta);
    const z = this.target.z + this.distance * cosPhi;

    this.perspectiveCamera.position.set(x, y, z);
    this.perspectiveCamera.lookAt(this.target);
    this.perspectiveCamera.updateMatrixWorld();

    this.orthographicCamera.position.set(x, y, z);
    this.orthographicCamera.lookAt(this.target);
    this.updateOrthoFrustum();
    this.orthographicCamera.updateMatrixWorld();
  }

  /**
   * Alinea el pivote de órbita (`target`) con la profundidad de `point` a lo largo del
   * eje de visión, sin alterar la imagen. En perspectiva la cámara se queda donde está
   * y la distancia pasa a ser la profundidad del punto; en paralela la escala la fija
   * el frustum, así que se conserva y la cámara solo se desliza por su eje (no se ve).
   */
  focusOrbitDepth(point: Vec3): void {
    const camPos = this.perspectiveCamera.position;
    const forward = new THREE.Vector3();
    this.perspectiveCamera.getWorldDirection(forward);
    const depth =
      (point.x - camPos.x) * forward.x +
      (point.y - camPos.y) * forward.y +
      (point.z - camPos.z) * forward.z;

    if (!Number.isFinite(depth) || depth < CameraController.MIN_DISTANCE) return;
    // Mantiene el mismo rango de distancias que el zoom; si el punto está más lejos,
    // no es un buen pivote y se deja el target actual.
    if (this.isPerspective && depth > 1200) return;

    this.target.set(
      camPos.x + forward.x * depth,
      camPos.y + forward.y * depth,
      camPos.z + forward.z * depth
    );
    if (this.isPerspective) this.distance = depth;
    this.updateCameras();
  }

  orbit(dxPixels: number, dyPixels: number): void {
    const sensitivity = 0.0065;
    this.theta -= dxPixels * sensitivity;
    this.phi = Math.max(0.03, Math.min(Math.PI - 0.03, this.phi - dyPixels * sensitivity));
    this.updateCameras();
  }

  pan(dxPixels: number, dyPixels: number, viewportHeight: number): void {
    const cam = this.activeCamera;
    const frustumH = this.orthoFrustumHeight();
    const worldPerPixel = frustumH / Math.max(1, viewportHeight);

    const forward = new THREE.Vector3();
    cam.getWorldDirection(forward);
    const right = new THREE.Vector3().crossVectors(forward, cam.up).normalize();
    const up = new THREE.Vector3().crossVectors(right, forward).normalize();

    this.target.addScaledVector(right, -dxPixels * worldPerPixel);
    this.target.addScaledVector(up, dyPixels * worldPerPixel);
    this.updateCameras();
  }

  /**
   * Zoom hacia el cursor. Si se pasa `focus` (el punto de superficie bajo el cursor),
   * la vista escala alrededor de ese punto: la cámara y el target se acercan a él en
   * la misma proporción, así que nunca lo atraviesan y el punto queda fijo en pantalla.
   * Sin `focus` se mantiene el comportamiento anterior (punto sobre el plano del target).
   */
  zoom(deltaY: number, ndcX = 0, ndcY = 0, focus?: Vec3 | null): void {
    const factor = deltaY > 0 ? 1.12 : 1 / 1.12;
    const prevDist = this.distance;
    const nextDist = Math.max(CameraController.MIN_DISTANCE, Math.min(1200, prevDist * factor));
    const scale = nextDist / prevDist;

    if (focus) {
      const camPos = this.perspectiveCamera.position;
      const forward = new THREE.Vector3();
      this.perspectiveCamera.getWorldDirection(forward);
      const depth =
        (focus.x - camPos.x) * forward.x +
        (focus.y - camPos.y) * forward.y +
        (focus.z - camPos.z) * forward.z;
      if (depth > CameraController.MIN_DISTANCE) {
        this.target.set(
          focus.x + (this.target.x - focus.x) * scale,
          focus.y + (this.target.y - focus.y) * scale,
          focus.z + (this.target.z - focus.z) * scale
        );
        this.distance = nextDist;
        this.updateCameras();
        return;
      }
    }

    // Zoom toward cursor point on target plane
    const ray = this.rayFromNDC(ndcX, ndcY);
    const camDir = new THREE.Vector3();
    this.activeCamera.getWorldDirection(camDir);
    const denom = camDir.dot(new THREE.Vector3(ray.dir.x, ray.dir.y, ray.dir.z));
    if (Math.abs(denom) > 0.1) {
      const planeT = prevDist / denom;
      const focusPt = new THREE.Vector3(
        ray.origin.x + ray.dir.x * planeT,
        ray.origin.y + ray.dir.y * planeT,
        ray.origin.z + ray.dir.z * planeT
      );
      const shiftRatio = 1 - nextDist / prevDist;
      this.target.lerp(focusPt, shiftRatio * 0.55);
    }

    this.distance = nextDist;
    this.updateCameras();
  }

  setStandardView(view: StandardView, bbox?: { min: Vec3; max: Vec3 } | null): void {
    if (bbox) {
      this.target.set(
        (bbox.min.x + bbox.max.x) * 0.5,
        (bbox.min.y + bbox.max.y) * 0.5,
        (bbox.min.z + bbox.max.z) * 0.5
      );
      const diag = Math.hypot(
        bbox.max.x - bbox.min.x,
        bbox.max.y - bbox.min.y,
        bbox.max.z - bbox.min.z
      );
      this.distance = Math.max(CameraController.MIN_DISTANCE * 10, diag * 1.8);
    } else {
      this.target.set(1.2, 2.5, 1.0);
      this.distance = 14.1;
    }

    switch (view) {
      case 'iso':
        this.theta = -1.35;
        this.phi = 1.37;
        break;
      case 'top':
        this.theta = -Math.PI / 2;
        this.phi = 0.03;
        break;
      case 'front':
        this.theta = -Math.PI / 2;
        this.phi = Math.PI / 2;
        break;
      case 'back':
        this.theta = Math.PI / 2;
        this.phi = Math.PI / 2;
        break;
      case 'right':
        this.theta = 0;
        this.phi = Math.PI / 2;
        break;
      case 'left':
        this.theta = Math.PI;
        this.phi = Math.PI / 2;
        break;
    }
    this.updateCameras();
  }

  zoomExtents(bbox: { min: Vec3; max: Vec3 } | null): void {
    if (!bbox) {
      this.setStandardView('iso', null);
      return;
    }
    this.target.set(
      (bbox.min.x + bbox.max.x) * 0.5,
      (bbox.min.y + bbox.max.y) * 0.5,
      (bbox.min.z + bbox.max.z) * 0.5
    );
    const diag = Math.hypot(
      bbox.max.x - bbox.min.x,
      bbox.max.y - bbox.min.y,
      bbox.max.z - bbox.min.z
    );
    this.distance = Math.max(CameraController.MIN_DISTANCE * 10, diag * 1.75);
    this.updateCameras();
  }

  rayFromNDC(ndcX: number, ndcY: number): { origin: Vec3; dir: Vec3 } {
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.activeCamera);
    return {
      origin: {
        x: raycaster.ray.origin.x,
        y: raycaster.ray.origin.y,
        z: raycaster.ray.origin.z,
      },
      dir: {
        x: raycaster.ray.direction.x,
        y: raycaster.ray.direction.y,
        z: raycaster.ray.direction.z,
      },
    };
  }

  /**
   * Allocation-free projector for scanning many points in one pointer event.
   * Equivalent to projectToScreen, with the camera matrices captured once.
   */
  createScreenProjector(width: number, height: number): ScreenProjector {
    const cam = this.activeCamera;
    const m = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).elements;
    return (p, out) => {
      const iw = 1 / (m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15]);
      const x = (m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12]) * iw;
      const y = (m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13]) * iw;
      const z = (m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14]) * iw;
      out.x = (x + 1) * 0.5 * width;
      out.y = (1 - y) * 0.5 * height;
      out.visible = z >= -1 && z <= 1;
    };
  }

  projectToScreen(
    worldPt: Vec3,
    width: number,
    height: number
  ): { x: number; y: number; visible: boolean } {
    const v = new THREE.Vector3(worldPt.x, worldPt.y, worldPt.z);
    v.project(this.activeCamera);
    const visible = v.z >= -1 && v.z <= 1;
    return {
      x: ((v.x + 1) * 0.5) * width,
      y: ((1 - v.y) * 0.5) * height,
      visible,
    };
  }
}
