import { Camera, MathUtils, Object3D, Quaternion, Vector3 } from 'three';
import { MONITOR_MAX_SCALE, MONITOR_MIN_SCALE } from './monitorObject';
import type { MonitorPlacementAdjustment } from './monitorControllerTypes';

/** Adjust the existing pose. Translation is in viewer-space metres, not pixels. */
export function adjustMonitorPlacement(group: Object3D, viewer: Camera, adjustment: MonitorPlacementAdjustment): boolean {
  if (adjustment.kind === 'scale') {
    if (!Number.isFinite(adjustment.factor) || adjustment.factor <= 0) return false;
    const scale = MathUtils.clamp(group.scale.x * adjustment.factor, MONITOR_MIN_SCALE, MONITOR_MAX_SCALE);
    if (scale === group.scale.x) return false;
    group.scale.setScalar(scale);
    return true;
  }
  if (adjustment.kind === 'translate') {
    if (!Number.isFinite(adjustment.meters) || adjustment.meters === 0) return false;
    const direction = adjustment.axis === 'right' ? new Vector3(1, 0, 0)
      : adjustment.axis === 'up' ? new Vector3(0, 1, 0) : new Vector3(0, 0, -1);
    direction.applyQuaternion(viewer.getWorldQuaternion(new Quaternion()));
    const position = group.getWorldPosition(new Vector3()).addScaledVector(direction, MathUtils.clamp(adjustment.meters, -12, 12));
    group.position.copy(group.parent ? group.parent.worldToLocal(position) : position);
    return true;
  }
  if (!Number.isFinite(adjustment.radians) || adjustment.radians === 0) return false;
  const angle = MathUtils.clamp(adjustment.radians, -Math.PI * 2, Math.PI * 2);
  if (adjustment.axis === 'yaw') {
    const axis = new Vector3(0, 1, 0);
    if (group.parent) axis.applyQuaternion(group.parent.getWorldQuaternion(new Quaternion()).invert());
    group.quaternion.premultiply(new Quaternion().setFromAxisAngle(axis, angle));
  } else if (adjustment.axis === 'pitch') group.rotateX(angle);
  else group.rotateZ(angle);
  return true;
}
