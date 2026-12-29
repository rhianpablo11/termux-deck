import type { VrProjection } from '../components/VrVideoCanvas';

export function detectVrFromTitle(raw?: string): VrProjection | null {
  const name = (raw || '').trim();
  if (!name) return null;
  if (
    /(?:^|[\s._\-([[])(vr[\s._-]?180|180[\s._-]?vr|180x180|180[\s._-]?sbs|sbs[\s._-]?180|180[\s._-]?lr|lr[\s._-]?180|180[\s._-]?3d|3d[\s._-]?180|hsbs|half[\s._-]?sbs|side[\s._-]?by[\s._-]?side|mkx200|fisheye190)(?:$|[\s._\-)\]])/i.test(
      name
    )
  ) {
    return '180-sbs';
  }
  if (
    /(?:^|[\s._\-([[])(360[\s._-]?tb|tb[\s._-]?360|360[\s._-]?ou|ou[\s._-]?360|360[\s._-]?3dv|360x360|top[\s._-]?bottom|over[\s._-]?under)(?:$|[\s._\-)\]])/i.test(
      name
    )
  ) {
    return '360-tb';
  }
  if (
    /(?:^|[\s._\-([[])(360[\s._-]?sbs|sbs[\s._-]?360|360[\s._-]?lr|lr[\s._-]?360)(?:$|[\s._\-)\]])/i.test(
      name
    )
  ) {
    return '360-sbs';
  }
  if (
    /(?:^|[\s._\-([[])(vr[\s._-]?360|360[\s._-]?vr|360deg|360°|equirect|equirectangular|spherical|360[\s._-]?mono)(?:$|[\s._\-)\]])/i.test(
      name
    )
  ) {
    return '360-mono';
  }
  return null;
}

export function vrBadgeLabel(proj: VrProjection | null | undefined): string | null {
  if (!proj) return null;
  if (proj === '180-sbs') return 'VR 180°';
  if (proj === '360-tb') return 'VR 360° TB';
  if (proj === '360-sbs') return 'VR 360° SBS';
  return 'VR 360°';
}
