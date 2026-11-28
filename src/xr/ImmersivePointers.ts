import { BufferGeometry, Group, Line, LineBasicMaterial, Matrix4, Ray, Vector3 } from 'three';
import type { ImmersiveMenu } from './ImmersiveMenu';

export class ImmersivePointers {
  private readonly geometry = new BufferGeometry().setFromPoints([new Vector3(), new Vector3(0, 0, -1)]);
  private readonly material = new LineBasicMaterial({ color: 0xbcebdd, transparent: true, opacity: .8, depthTest: false });
  private readonly beams = new Map<XRInputSource, Line>();
  private readonly matrix = new Matrix4();
  private readonly ray = new Ray();
  private readonly candidate = new Ray();
  private lastPose?: XRPose;
  private readonly noHit = new Ray(new Vector3(), new Vector3(0, 1, 0));

  constructor(private readonly rig: Group, private readonly onTrackingLost?: (source: XRInputSource) => void) {}

  rayFor(source: XRInputSource, frame: XRFrame, reference: XRReferenceSpace, out: Ray): boolean {
    const pose = frame.getPose(source.targetRaySpace, reference);
    if (!pose) return false;
    this.lastPose = pose;
    this.rig.updateWorldMatrix(true, false);
    this.matrix.fromArray(pose.transform.matrix).premultiply(this.rig.matrixWorld);
    out.origin.setFromMatrixPosition(this.matrix);
    out.direction.set(0, 0, -1).transformDirection(this.matrix);
    return true;
  }

  update(frame: XRFrame, reference: XRReferenceSpace, menu: ImmersiveMenu): void {
    for (const beam of this.beams.values()) beam.visible = false;
    let nearest = Infinity, found = false;
    const sources = frame.session.inputSources;
    // When a controller/hand ray exists, a simultaneous gaze ray is a fallback,
    // not a second competing targeting mode.
    let hasPointer = false;
    for (const source of sources) if (source.targetRayMode === 'tracked-pointer') hasPointer = true;
    for (const source of sources) {
      if (source.targetRayMode === 'screen' || (hasPointer && source.targetRayMode === 'gaze')) continue;
      if (!this.rayFor(source, frame, reference, this.ray)) {
        menu.removeSource(source); this.onTrackingLost?.(source); continue;
      }
      const hit = menu.testRay(this.ray);
      if (hit && hit.distance < nearest) { nearest = hit.distance; this.candidate.copy(this.ray); found = true; }
      if (!menu.open && !hit) continue;
      let beam = this.beams.get(source);
      if (!beam) {
        beam = new Line(this.geometry, this.material); beam.frustumCulled = false; beam.renderOrder = 9001;
        this.rig.add(beam); this.beams.set(source, beam);
      }
      const pose = this.lastPose!;
      beam.position.set(pose.transform.position.x, pose.transform.position.y, pose.transform.position.z);
      beam.quaternion.set(pose.transform.orientation.x, pose.transform.orientation.y, pose.transform.orientation.z, pose.transform.orientation.w);
      beam.scale.z = hit?.distance ?? 1.5; beam.visible = true;
    }
    if (found) menu.point(this.candidate);
    else menu.point(this.noHit);
    for (const [source, beam] of this.beams) {
      let connected = false;
      for (const current of sources) if (source === current) connected = true;
      if (!connected) { beam.removeFromParent(); this.beams.delete(source); }
    }
  }
  clear(): void { for (const beam of this.beams.values()) beam.visible = false; }
  reset(): void {
    for (const beam of this.beams.values()) beam.removeFromParent();
    this.beams.clear(); this.lastPose = undefined;
  }
  dispose(): void { this.reset(); this.geometry.dispose(); this.material.dispose(); }
}
