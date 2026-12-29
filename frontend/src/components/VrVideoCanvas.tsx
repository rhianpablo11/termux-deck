import { RefObject, useEffect, useRef } from 'react';
import * as THREE from 'three';

export type VrProjection = '180-sbs' | '360-mono' | '360-tb' | '360-sbs';

export interface VrGyroStatus {
  state: 'off' | 'active' | 'insecure' | 'denied' | 'unsupported';
  message?: string;
}

interface Props {
  videoRef: RefObject<HTMLVideoElement | null>;
  projection: VrProjection;
  stereoSplit: boolean;
  gyroEnabled: boolean;
  recenterNonce?: number;
  onGyroStatus?: (status: VrGyroStatus) => void;
  onTap?: () => void;
}

export async function requestVrGyroPermission(): Promise<
  'granted' | 'denied' | 'insecure' | 'unsupported'
> {
  if (typeof window === 'undefined') return 'unsupported';
  if (!window.isSecureContext) return 'insecure';
  if (typeof DeviceOrientationEvent === 'undefined') return 'unsupported';
  const reqFn = (
    DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    }
  ).requestPermission;
  if (typeof reqFn === 'function') {
    try {
      const res = await reqFn();
      return res === 'granted' ? 'granted' : 'denied';
    } catch {
      return 'denied';
    }
  }
  return 'granted';
}

function buildSphereGeometry(
  projection: VrProjection,
  eye: 'mono' | 'left' | 'right'
): THREE.SphereGeometry {
  const is180 = projection === '180-sbs';
  const geom = is180
    ? new THREE.SphereGeometry(500, 64, 32, Math.PI, Math.PI, 0, Math.PI)
    : new THREE.SphereGeometry(500, 64, 32);

  // Inverte eixo X para visualizar pelo lado de dentro sem espelhar
  geom.scale(-1, 1, 1);

  if (eye !== 'mono') {
    const uv = geom.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i);
      const v = uv.getY(i);
      if (projection === '360-tb') {
        // Topo = olho esquerdo (v: 0.5..1), base = olho direito (v: 0..0.5)
        uv.setY(i, eye === 'left' ? v * 0.5 + 0.5 : v * 0.5);
      } else {
        // SBS (180° ou 360°): esquerda = olho esquerdo (u: 0..0.5), direita = olho direito (u: 0.5..1)
        uv.setX(i, eye === 'left' ? u * 0.5 : u * 0.5 + 0.5);
      }
    }
    uv.needsUpdate = true;
  }

  return geom;
}

function disposeGroup(group: THREE.Group): void {
  const seenGeom = new Set<THREE.BufferGeometry>();
  const seenMat = new Set<THREE.Material>();
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      if (obj.geometry && !seenGeom.has(obj.geometry)) {
        seenGeom.add(obj.geometry);
        obj.geometry.dispose();
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m && !seenMat.has(m)) {
          seenMat.add(m);
          m.dispose();
        }
      }
    }
  });
  group.clear();
}

export function VrVideoCanvas({
  videoRef,
  projection,
  stereoSplit,
  gyroEnabled,
  recenterNonce = 0,
  onGyroStatus,
  onTap,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);

  const stereoSplitRef = useRef(stereoSplit);
  stereoSplitRef.current = stereoSplit;

  const gyroEnabledRef = useRef(gyroEnabled);
  gyroEnabledRef.current = gyroEnabled;

  const projectionRef = useRef(projection);
  projectionRef.current = projection;

  const onTapRef = useRef(onTap);
  onTapRef.current = onTap;

  const onGyroStatusRef = useRef(onGyroStatus);
  onGyroStatusRef.current = onGyroStatus;

  const sceneRef = useRef<THREE.Scene | null>(null);
  const textureRef = useRef<THREE.VideoTexture | null>(null);
  const meshGroupRef = useRef<THREE.Group | null>(null);

  const yawRef = useRef(0);
  const pitchRef = useRef(0);
  const fovRef = useRef(78);

  const gyroAlphaRef = useRef<number | null>(null);
  const gyroBetaRef = useRef<number | null>(null);
  const gyroGammaRef = useRef<number | null>(null);
  const gyroBaseYawRef = useRef<number | null>(null);
  const gyroGotEventRef = useRef(false);

  // Recentraliza visão quando recenterNonce muda
  useEffect(() => {
    yawRef.current = 0;
    pitchRef.current = 0;
    fovRef.current = 78;
    gyroBaseYawRef.current = gyroAlphaRef.current;
  }, [recenterNonce]);

  // Reconstrói geometria apenas quando projeção muda (preserva VideoTexture e WebGLRenderer)
  useEffect(() => {
    yawRef.current = 0;
    pitchRef.current = 0;
    const group = meshGroupRef.current;
    const texture = textureRef.current;
    if (!group || !texture) return;

    disposeGroup(group);

    if (projection === '360-mono') {
      const geom = buildSphereGeometry(projection, 'mono');
      const mat = new THREE.MeshBasicMaterial({ map: texture, side: THREE.FrontSide });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.layers.enable(1);
      mesh.layers.enable(2);
      group.add(mesh);
    } else {
      const geomL = buildSphereGeometry(projection, 'left');
      const matL = new THREE.MeshBasicMaterial({ map: texture, side: THREE.FrontSide });
      const meshL = new THREE.Mesh(geomL, matL);
      meshL.layers.set(1);

      const geomR = buildSphereGeometry(projection, 'right');
      const matR = new THREE.MeshBasicMaterial({ map: texture, side: THREE.FrontSide });
      const meshR = new THREE.Mesh(geomR, matR);
      meshR.layers.set(2);

      group.add(meshL, meshR);
    }
  }, [projection]);

  // Gerencia status e listener de giroscópio
  useEffect(() => {
    if (!gyroEnabled) {
      onGyroStatusRef.current?.({ state: 'off' });
      return;
    }
    if (!window.isSecureContext) {
      onGyroStatusRef.current?.({
        state: 'insecure',
        message: 'Giroscópio requer HTTPS (arraste para girar).',
      });
      return;
    }
    if (typeof DeviceOrientationEvent === 'undefined') {
      onGyroStatusRef.current?.({
        state: 'unsupported',
        message: 'Giroscópio indisponível neste dispositivo.',
      });
      return;
    }

    gyroGotEventRef.current = false;
    gyroBaseYawRef.current = null;
    onGyroStatusRef.current?.({ state: 'active' });

    const onOrientation = (ev: DeviceOrientationEvent) => {
      if (ev.alpha === null && ev.beta === null && ev.gamma === null) return;
      gyroGotEventRef.current = true;
      gyroAlphaRef.current = ev.alpha ?? 0;
      gyroBetaRef.current = ev.beta ?? 0;
      gyroGammaRef.current = ev.gamma ?? 0;
      if (gyroBaseYawRef.current === null) {
        gyroBaseYawRef.current = ev.alpha ?? 0;
      }
    };

    window.addEventListener('deviceorientation', onOrientation, true);
    const fallbackTimer = window.setTimeout(() => {
      if (!gyroGotEventRef.current && gyroEnabledRef.current) {
        onGyroStatusRef.current?.({
          state: 'unsupported',
          message: 'Sem sinal de giroscópio (use arraste).',
        });
      }
    }, 1800);

    return () => {
      window.clearTimeout(fallbackTimer);
      window.removeEventListener('deviceorientation', onOrientation, true);
    };
  }, [gyroEnabled]);

  // Monta cena Three.js, renderer, resize observer e gestos
  useEffect(() => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container || !video) return;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.autoClear = false;
    container.appendChild(renderer.domElement);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.touchAction = 'none';

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(fovRef.current, 16 / 9, 1, 1100);
    camera.layers.enable(1);
    camera.rotation.order = 'YXZ';

    const stereoCam = new THREE.StereoCamera();
    stereoCam.eyeSep = 0.064;
    stereoCam.aspect = 0.5;
    stereoCam.cameraL.layers.set(1);
    stereoCam.cameraR.layers.set(2);

    const texture = new THREE.VideoTexture(video);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    textureRef.current = texture;

    const group = new THREE.Group();
    meshGroupRef.current = group;
    scene.add(group);

    // Build initial geometry for current projection immediately
    if (projection === '360-mono') {
      const geom = buildSphereGeometry(projection, 'mono');
      const mat = new THREE.MeshBasicMaterial({ map: texture, side: THREE.FrontSide });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.layers.enable(1);
      mesh.layers.enable(2);
      group.add(mesh);
    } else {
      const geomL = buildSphereGeometry(projection, 'left');
      const matL = new THREE.MeshBasicMaterial({ map: texture, side: THREE.FrontSide });
      const meshL = new THREE.Mesh(geomL, matL);
      meshL.layers.set(1);
      const geomR = buildSphereGeometry(projection, 'right');
      const matR = new THREE.MeshBasicMaterial({ map: texture, side: THREE.FrontSide });
      const meshR = new THREE.Mesh(geomR, matR);
      meshR.layers.set(2);
      group.add(meshL, meshR);
    }

    let viewW = container.clientWidth || 640;
    let viewH = container.clientHeight || 360;
    const resize = () => {
      viewW = Math.max(1, container.clientWidth);
      viewH = Math.max(1, container.clientHeight);
      renderer.setSize(viewW, viewH, false);
      camera.aspect = viewW / viewH;
      camera.updateProjectionMatrix();
    };
    resize();

    const ro = new ResizeObserver(resize);
    ro.observe(container);

    // Gestos: drag para girar, pinça/scroll para FOV, tap para alternar HUD
    const pointers = new Map<number, { x: number; y: number }>();
    let downX = 0;
    let downY = 0;
    let downTime = 0;
    let moved = false;
    let lastPinchDist = 0;
    let lastX = 0;
    let lastY = 0;

    const onPointerDown = (e: PointerEvent) => {
      e.stopPropagation();
      try {
        renderer.domElement.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) {
        downX = e.clientX;
        downY = e.clientY;
        lastX = e.clientX;
        lastY = e.clientY;
        downTime = Date.now();
        moved = false;
      } else if (pointers.size === 2) {
        moved = true;
        const pts = Array.from(pointers.values());
        lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId)) return;
      e.stopPropagation();
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 1) {
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        if (Math.hypot(e.clientX - downX, e.clientY - downY) > 7) moved = true;
        const sens = (fovRef.current / 78) * 0.0042;
        yawRef.current += dx * sens;
        if (projectionRef.current === '180-sbs') {
          yawRef.current = Math.max(
            -Math.PI / 2,
            Math.min(Math.PI / 2, yawRef.current)
          );
        }
        pitchRef.current = Math.max(
          -Math.PI / 2 + 0.05,
          Math.min(Math.PI / 2 - 0.05, pitchRef.current + dy * sens)
        );
      } else if (pointers.size === 2) {
        const pts = Array.from(pointers.values());
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (lastPinchDist > 0) {
          const delta = lastPinchDist - dist;
          fovRef.current = Math.max(45, Math.min(110, fovRef.current + delta * 0.14));
        }
        lastPinchDist = dist;
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      e.stopPropagation();
      const wasSingle = pointers.size === 1;
      pointers.delete(e.pointerId);
      if (pointers.size < 2) lastPinchDist = 0;
      if (wasSingle && !moved && Date.now() - downTime < 280) {
        onTapRef.current?.();
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      fovRef.current = Math.max(45, Math.min(110, fovRef.current + e.deltaY * 0.04));
    };

    const dom = renderer.domElement;
    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('pointermove', onPointerMove);
    dom.addEventListener('pointerup', onPointerUp);
    dom.addEventListener('pointercancel', onPointerUp);
    dom.addEventListener('wheel', onWheel, { passive: false });

    // Helpers matemáticos para giroscópio (DeviceOrientation -> Quaternion)
    const zee = new THREE.Vector3(0, 0, 1);
    const euler = new THREE.Euler();
    const q0 = new THREE.Quaternion();
    const q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // -PI/2 em X
    const qOffset = new THREE.Quaternion();
    const qGyro = new THREE.Quaternion();
    const qDrag = new THREE.Quaternion();
    const dragEuler = new THREE.Euler(0, 0, 0, 'YXZ');

    let rafId = 0;
    const renderLoop = () => {
      rafId = window.requestAnimationFrame(renderLoop);

      if (Math.abs(camera.fov - fovRef.current) > 0.05) {
        camera.fov = fovRef.current;
        camera.updateProjectionMatrix();
      }

      if (
        gyroEnabledRef.current &&
        gyroGotEventRef.current &&
        gyroAlphaRef.current !== null &&
        gyroBetaRef.current !== null &&
        gyroGammaRef.current !== null
      ) {
        const baseA = gyroBaseYawRef.current ?? 0;
        const alpha = THREE.MathUtils.degToRad(gyroAlphaRef.current - baseA);
        const beta = THREE.MathUtils.degToRad(gyroBetaRef.current);
        const gamma = THREE.MathUtils.degToRad(gyroGammaRef.current);
        const screenAngle =
          typeof window.screen?.orientation?.angle === 'number'
            ? THREE.MathUtils.degToRad(window.screen.orientation.angle)
            : 0;

        euler.set(beta, alpha, -gamma, 'YXZ');
        qGyro.setFromEuler(euler);
        qGyro.multiply(q1);
        qGyro.multiply(q0.setFromAxisAngle(zee, -screenAngle));

        // Ajuste fino manual (arraste) somado sobre o giroscópio
        dragEuler.set(pitchRef.current, yawRef.current, 0, 'YXZ');
        qDrag.setFromEuler(dragEuler);
        qOffset.copy(qDrag).multiply(qGyro);
        camera.quaternion.copy(qOffset);
      } else {
        camera.rotation.order = 'YXZ';
        camera.rotation.y = yawRef.current;
        camera.rotation.x = pitchRef.current;
        camera.rotation.z = 0;
      }

      renderer.clear();
      if (stereoSplitRef.current) {
        const halfW = Math.floor(viewW / 2);
        camera.aspect = halfW / viewH;
        camera.updateProjectionMatrix();
        stereoCam.aspect = 0.5;
        stereoCam.update(camera);

        renderer.setScissorTest(true);
        // Olho esquerdo
        renderer.setViewport(0, 0, halfW, viewH);
        renderer.setScissor(0, 0, halfW, viewH);
        renderer.render(scene, stereoCam.cameraL);
        // Olho direito
        renderer.setViewport(halfW, 0, viewW - halfW, viewH);
        renderer.setScissor(halfW, 0, viewW - halfW, viewH);
        renderer.render(scene, stereoCam.cameraR);
        renderer.setScissorTest(false);
      } else {
        const targetAspect = viewW / viewH;
        if (Math.abs(camera.aspect - targetAspect) > 0.001) {
          camera.aspect = targetAspect;
          camera.updateProjectionMatrix();
        }
        renderer.setScissorTest(false);
        renderer.setViewport(0, 0, viewW, viewH);
        camera.layers.set(1);
        renderer.render(scene, camera);
      }
    };
    renderLoop();

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointermove', onPointerMove);
      dom.removeEventListener('pointerup', onPointerUp);
      dom.removeEventListener('pointercancel', onPointerUp);
      dom.removeEventListener('wheel', onWheel);
      disposeGroup(group);
      texture.dispose();
      renderer.dispose();
      if (dom.parentNode === container) {
        container.removeChild(dom);
      }
      sceneRef.current = null;
      textureRef.current = null;
      meshGroupRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoRef]);

  return <div ref={containerRef} className="absolute inset-0 z-10 overflow-hidden bg-black" />;
}
