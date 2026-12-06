import { BufferGeometry, Group, Line, LineBasicMaterial, Matrix4, Mesh, MeshBasicMaterial, Quaternion, Ray, RingGeometry, Vector3 } from 'three';
import type { ImmersiveMenu } from './ImmersiveMenu';

const FRONT = new Vector3(0, 0, 1);

/** A single admitted source owns the beam and reticle. Grip is never a ray origin. */
export class ImmersivePointers {
  private readonly geometry = new BufferGeometry().setFromPoints([new Vector3(), new Vector3(0, 0, -1)]);
  private readonly material = new LineBasicMaterial({ color: 0xbcebdd, transparent: true, opacity: .8, depthTest: false });
  private readonly beam = new Line(this.geometry, this.material);
  private readonly reticle = new Mesh(new RingGeometry(.006, .010, 24), new MeshBasicMaterial({
    color: 0xe0f6ed, depthTest: false, depthWrite: false, toneMapped: false,
  }));
  private readonly matrix = new Matrix4();
  private readonly inverse = new Matrix4();
  private readonly scale = new Matrix4();
  private readonly rotation = new Quaternion();
  private readonly direction = new Vector3();
  private readonly point = new Vector3();
  private readonly ray = new Ray();
  private readonly noHit = new Ray(new Vector3(), new Vector3(0, 1, 0));
  private source?: XRInputSource;
  private valid = false;

  constructor(private readonly rig: Group, private readonly onTrackingLost?: (source: XRInputSource) => void) {
    this.beam.matrixAutoUpdate = this.reticle.matrixAutoUpdate = false;
    this.beam.frustumCulled = this.reticle.frustumCulled = false;
    this.beam.renderOrder = this.reticle.renderOrder = 9001;
    this.rig.add(this.beam, this.reticle); this.clear();
  }

  rayFor(source: XRInputSource, frame: XRFrame, reference: XRReferenceSpace, out: Ray): boolean {
    const pose = frame.getPose(source.targetRaySpace, reference);
    if (!pose) return false;
    this.rig.updateWorldMatrix(true, false);
    this.matrix.fromArray(pose.transform.matrix).premultiply(this.rig.matrixWorld);
    out.origin.setFromMatrixPosition(this.matrix);
    out.direction.set(0, 0, -1).transformDirection(this.matrix);
    return out.origin.toArray().every(Number.isFinite) && out.direction.toArray().every(Number.isFinite);
  }

  update(frame: XRFrame, reference: XRReferenceSpace, menu: ImmersiveMenu, source?: XRInputSource, enabled = true): void {
    this.clear(); this.source = source;
    if (!source || !enabled) { menu.point(this.noHit); return; }
    if (!this.rayFor(source, frame, reference, this.ray)) {
      menu.removeSource(source); this.onTrackingLost?.(source); menu.point(this.noHit); return;
    }
    this.valid = true;
    menu.drag(source, this.ray);
    const hit = menu.point(this.ray);
    if (!menu.open && !hit) return;
    this.inverse.copy(this.rig.matrixWorld).invert();
    this.scale.makeScale(1, 1, hit?.distance ?? 1.5);
    this.beam.matrix.copy(this.inverse).multiply(this.matrix).multiply(this.scale);
    this.beam.matrixWorldNeedsUpdate = true; this.beam.visible = true;
    if (!hit) return;
    this.ray.at(Math.max(0, hit.distance - .001), this.point);
    this.direction.copy(this.ray.direction).negate(); this.rotation.setFromUnitVectors(FRONT, this.direction);
    const pressed = menu.feedbackKind === 'pressed';
    this.scale.makeScale(pressed ? 1.3 : 1, pressed ? 1.3 : 1, 1);
    this.reticle.matrix.makeRotationFromQuaternion(this.rotation).setPosition(this.point);
    this.reticle.matrix.premultiply(this.inverse).multiply(this.scale);
    this.reticle.matrixWorldNeedsUpdate = true; this.reticle.visible = true;
    this.reticle.material.color.setHex(pressed ? 0xffffff : 0xc8eddf);
    this.reticle.updateWorldMatrix(true, false);
  }
  diagnostics(sources: XRInputSourceArray | undefined) {
    let sourceOrdinal = -1, index = 0;
    if (sources) for (const source of sources) { if (source === this.source) sourceOrdinal = index; index++; }
    return { reticle: { visible: this.reticle.visible, matrix: [...this.reticle.matrixWorld.elements] },
      ray: this.valid ? { origin: this.ray.origin.toArray(), direction: this.ray.direction.toArray(), sourceOrdinal } : undefined };
  }
  clear(): void { this.beam.visible = this.reticle.visible = this.valid = false; }
  reset(): void { this.clear(); this.source = undefined; }
  dispose(): void {
    this.reset(); this.beam.removeFromParent(); this.reticle.removeFromParent();
    this.geometry.dispose(); this.material.dispose(); this.reticle.geometry.dispose(); this.reticle.material.dispose();
  }
}
