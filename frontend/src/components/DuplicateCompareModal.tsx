import {
  PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Columns2,
  Copy,
  Eye,
  Link2,
  Maximize,
  Minimize,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  StepBack,
  StepForward,
  Trash2,
  Unlink2,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
} from 'lucide-react';
import { ConfirmModal } from './ConfirmModal';
import { api } from '../lib/api';
import { formatBytes, formatVideoDuration } from '../lib/format';
import type { DuplicateGroup, DuplicateItem } from '../lib/types';

const ZOOM_PRESETS = [1, 2, 4];
const SPEEDS = [1, 0.5, 0.25];

function formatShortDate(unixSec: number): string {
  try {
    return new Date(unixSec * 1000).toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
    });
  } catch {
    return '';
  }
}

function fmtSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function fmtBitrate(kbps: number | null | undefined): string {
  if (!kbps || kbps <= 0) return '';
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${Math.round(kbps)} kbps`;
}

interface Props {
  group: DuplicateGroup;
  isVault: boolean;
  leftIdx: number;
  rightIdx: number;
  selectedPaths: Set<string>;
  readOnlyDecisions?: boolean;
  leftLabel?: string;
  rightLabel?: string;
  onDeleteNow?: (item: DuplicateItem, permanent: boolean) => Promise<void>;
  trashEnabled?: boolean;
  trashDays?: number;
  onChangeSideIdx: (side: 'left' | 'right', idx: number) => void;
  onTogglePath: (path: string) => void;
  onClose: () => void;
}

export function DuplicateCompareModal({
  group,
  isVault,
  leftIdx,
  rightIdx,
  selectedPaths,
  readOnlyDecisions = false,
  leftLabel = 'ESQ.',
  rightLabel = 'DIR.',
  onDeleteNow,
  trashEnabled = true,
  trashDays = 30,
  onChangeSideIdx,
  onTogglePath,
  onClose,
}: Props) {
  const left = group.files[leftIdx] || group.files[0];
  const right = group.files[rightIdx] || group.files[1] || group.files[0];
  const bothVideos = Boolean(left.is_video && right.is_video);
  const bothImages = Boolean(left.is_image && right.is_image);
  const canCurtain = bothVideos || bothImages;
  const isVisualGroup = group.match_type === 'visual';

  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const leftVideoRef = useRef<HTMLVideoElement>(null);
  const rightVideoRef = useRef<HTMLVideoElement>(null);

  const [viewMode, setViewMode] = useState<'curtain' | 'side'>(
    isVisualGroup && canCurtain ? 'curtain' : 'side'
  );
  const [curtainPct, setCurtainPct] = useState(50);
  const [holdLeft, setHoldLeft] = useState(false);

  const [playing, setPlaying] = useState(false);
  const [synced, setSynced] = useState(true);
  const [audioSide, setAudioSide] = useState<'mute' | 'left' | 'right'>('mute');
  const [offsetSec, setOffsetSec] = useState(0); // rightTime = leftTime + offsetSec
  const [currentTime, setCurrentTime] = useState(0);
  const [speed, setSpeed] = useState(1);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [interacting, setInteracting] = useState(false);

  const [nativeFs, setNativeFs] = useState(false);
  const [pseudoFs, setPseudoFs] = useState(false);
  const isFullscreen = nativeFs || pseudoFs;

  const [leftMeta, setLeftMeta] = useState<{ w?: number; h?: number; dur?: number }>({});
  const [rightMeta, setRightMeta] = useState<{ w?: number; h?: number; dur?: number }>({});
  const [leftErr, setLeftErr] = useState(false);
  const [rightErr, setRightErr] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DuplicateItem | null>(null);
  const [deletingNow, setDeletingNow] = useState(false);

  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const draggingCurtainRef = useRef(false);
  const pinchStartDistRef = useRef<number | null>(null);
  const pinchStartZoomRef = useRef(1);
  const panStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const resumeRef = useRef<{ leftT: number; rightT: number; playing: boolean }>({
    leftT: 0,
    rightT: 0,
    playing: false,
  });

  const effectiveCurtain = holdLeft ? 100 : curtainPct;

  const streamUrlFor = (item: DuplicateItem) =>
    isVault ? api.vaultOpenDownloadUrl(item.path, true) : api.downloadUrl(item.path, true);

  const thumbUrlFor = (item: DuplicateItem, large = false) =>
    isVault
      ? api.vaultOpenThumbUrl(item.path, large ? 720 : 480)
      : api.thumbUrl(item.path, large ? 720 : 480);

  // Reset media state when switching compared files (auto-align clip/cut offset if provided)
  useEffect(() => {
    const autoOff =
      Math.round(((left.clip_offset_sec || 0) - (right.clip_offset_sec || 0)) * 10) / 10;
    const isClipAligned = bothVideos && Math.abs(autoOff) >= 0.5;
    const initL = isClipAligned ? Math.max(0, -autoOff) : 0;
    const initR = isClipAligned ? Math.max(0, initL + autoOff) : 0;
    setPlaying(false);
    setCurrentTime(initL);
    setOffsetSec(isClipAligned ? autoOff : 0);
    setSpeed(1);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setHoldLeft(false);
    setCurtainPct(50);
    setLeftMeta({});
    setRightMeta({});
    setLeftErr(false);
    setRightErr(false);
    resumeRef.current = { leftT: initL, rightT: initR, playing: false };
    leftVideoRef.current?.pause();
    rightVideoRef.current?.pause();
  }, [left.path, right.path, left.clip_offset_sec, right.clip_offset_sec, bothVideos]);

  // Pause both on unmount
  useEffect(() => {
    return () => {
      leftVideoRef.current?.pause();
      rightVideoRef.current?.pause();
    };
  }, []);

  // Audio routing (default muted to avoid echo)
  useEffect(() => {
    const lv = leftVideoRef.current;
    const rv = rightVideoRef.current;
    if (lv) lv.muted = audioSide !== 'left';
    if (rv) rv.muted = audioSide !== 'right';
  }, [audioSide, left.path, right.path, viewMode, pseudoFs]);

  // Playback rate
  useEffect(() => {
    if (leftVideoRef.current) leftVideoRef.current.playbackRate = speed;
    if (rightVideoRef.current) rightVideoRef.current.playbackRate = speed;
  }, [speed, viewMode, pseudoFs, left.path, right.path]);

  // Fullscreen & Escape key
  useEffect(() => {
    const onFs = () => setNativeFs(document.fullscreenElement === containerRef.current);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (pseudoFs) setPseudoFs(false);
        else if (!document.fullscreenElement) onClose();
      }
    };
    document.addEventListener('fullscreenchange', onFs);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      window.removeEventListener('keydown', onKey);
    };
  }, [pseudoFs, onClose]);

  const leftDur = leftMeta.dur || left.duration || 0;
  const rightDur = rightMeta.dur || right.duration || 0;
  const maxDur = Math.max(leftDur, rightDur, 0);
  const leftW = leftMeta.w || left.width || null;
  const leftH = leftMeta.h || left.height || null;
  const rightW = rightMeta.w || right.width || null;
  const rightH = rightMeta.h || right.height || null;
  const durDiff = leftDur > 0 && rightDur > 0 ? rightDur - leftDur : 0;
  const leftFps = left.fps && left.fps > 0 ? Math.round(left.fps) : null;
  const rightFps = right.fps && right.fps > 0 ? Math.round(right.fps) : null;
  const leftBr = fmtBitrate(left.bitrate_kbps);
  const rightBr = fmtBitrate(right.bitrate_kbps);

  // Restore time & play state cleanly when switching viewMode or fullscreen portal
  useEffect(() => {
    if (!bothVideos) return;
    const lv = leftVideoRef.current;
    const rv = rightVideoRef.current;
    if (!lv || !rv) return;
    const snap = resumeRef.current;
    const timer = setTimeout(() => {
      try {
        if (snap.leftT > 0) lv.currentTime = snap.leftT;
        if (snap.rightT > 0) rv.currentTime = snap.rightT;
      } catch {
        // ignore
      }
      lv.playbackRate = speed;
      rv.playbackRate = speed;
      lv.muted = audioSide !== 'left';
      rv.muted = audioSide !== 'right';
      if (snap.playing) {
        Promise.allSettled([lv.play(), rv.play()]).catch(() => {});
      }
    }, 60);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode, pseudoFs]);

  // Frame-tight drift correction via requestAnimationFrame in Sync mode
  useEffect(() => {
    if (!bothVideos || !playing || !synced) return;
    let rafId = 0;
    const tick = () => {
      const lv = leftVideoRef.current;
      const rv = rightVideoRef.current;
      if (lv && rv) {
        const lt = lv.currentTime || 0;
        setCurrentTime(lt);
        resumeRef.current.leftT = lt;
        resumeRef.current.rightT = rv.currentTime || 0;
        const targetR = Math.max(
          0,
          Math.min(rv.duration || Number.MAX_SAFE_INTEGER, lt + offsetSec)
        );
        if (rv.readyState >= 2 && Math.abs(rv.currentTime - targetR) > 0.12 && Number.isFinite(targetR)) {
          try {
            rv.currentTime = targetR;
          } catch {
            // ignore seek contention
          }
        }
        if (lv.paused !== rv.paused) {
          if (lv.paused) rv.pause();
          else rv.play().catch(() => {});
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [bothVideos, playing, synced, offsetSec]);

  const clampPan = useCallback((x: number, y: number, z: number) => {
    if (z <= 1.01) return { x: 0, y: 0 };
    const maxPct = ((z - 1) / 2) * 100;
    return {
      x: Math.max(-maxPct, Math.min(maxPct, x)),
      y: Math.max(-maxPct, Math.min(maxPct, y)),
    };
  }, []);

  const setZoomLevel = useCallback(
    (next: number) => {
      const clamped = Math.max(1, Math.min(6, Math.round(next * 20) / 20));
      if (clamped <= 1.01) {
        setZoom(1);
        setPan({ x: 0, y: 0 });
      } else {
        setZoom(clamped);
        setPan((prev) => clampPan(prev.x, prev.y, clamped));
      }
    },
    [clampPan]
  );

  // Non-passive wheel zoom listener so scrolling the page/modal doesn't fight zoom
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !canCurtain) return;
    const onWheel = (ev: WheelEvent) => {
      if (ev.ctrlKey || zoom > 1 || viewMode === 'curtain') {
        ev.preventDefault();
        setZoomLevel(ev.deltaY < 0 ? zoom * 1.2 : zoom / 1.2);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [canCurtain, zoom, viewMode, setZoomLevel]);

  const switchViewMode = (next: 'curtain' | 'side') => {
    if (next === viewMode) return;
    if (bothVideos) {
      resumeRef.current = {
        leftT: leftVideoRef.current?.currentTime || currentTime,
        rightT: rightVideoRef.current?.currentTime || Math.max(0, currentTime + offsetSec),
        playing,
      };
    }
    setHoldLeft(false);
    setViewMode(next);
  };

  const handlePlayPause = async () => {
    const lv = leftVideoRef.current;
    const rv = rightVideoRef.current;
    if (!lv || !rv) return;
    if (playing) {
      lv.pause();
      rv.pause();
      setPlaying(false);
      resumeRef.current.playing = false;
    } else {
      if (synced) {
        const targetR = Math.max(
          0,
          Math.min(rv.duration || Number.MAX_SAFE_INTEGER, lv.currentTime + offsetSec)
        );
        if (Math.abs(rv.currentTime - targetR) > 0.12 && Number.isFinite(targetR)) {
          try {
            rv.currentTime = targetR;
          } catch {
            // ignore
          }
        }
      }
      lv.playbackRate = speed;
      rv.playbackRate = speed;
      await Promise.allSettled([lv.play(), rv.play()]);
      const nowPlaying = !lv.paused;
      setPlaying(nowPlaying);
      resumeRef.current.playing = nowPlaying;
    }
  };

  const cycleSpeed = () => {
    const idx = SPEEDS.indexOf(speed);
    setSpeed(SPEEDS[(idx + 1) % SPEEDS.length]);
  };

  const handleSeek = (nextSec: number) => {
    const lv = leftVideoRef.current;
    const rv = rightVideoRef.current;
    if (!lv || !rv) return;
    const clampedL = Math.max(0, Math.min(lv.duration || maxDur || nextSec, nextSec));
    setCurrentTime(clampedL);
    resumeRef.current.leftT = clampedL;
    try {
      lv.currentTime = clampedL;
    } catch {
      // ignore
    }
    if (synced) {
      const targetR = Math.max(
        0,
        Math.min(rv.duration || maxDur || nextSec, clampedL + offsetSec)
      );
      resumeRef.current.rightT = targetR;
      try {
        rv.currentTime = targetR;
      } catch {
        // ignore
      }
    }
  };

  const stepFrame = (delta: number) => {
    const lv = leftVideoRef.current;
    const rv = rightVideoRef.current;
    if (playing && lv && rv) {
      lv.pause();
      rv.pause();
      setPlaying(false);
      resumeRef.current.playing = false;
    }
    handleSeek((lv?.currentTime ?? currentTime) + delta);
  };

  const applyOffset = (nextOffset: number) => {
    const rounded = Math.round(nextOffset * 10) / 10;
    setOffsetSec(rounded);
    const lv = leftVideoRef.current;
    const rv = rightVideoRef.current;
    if (lv && rv) {
      const targetR = Math.max(
        0,
        Math.min(rv.duration || Number.MAX_SAFE_INTEGER, lv.currentTime + rounded)
      );
      resumeRef.current.rightT = targetR;
      try {
        rv.currentTime = targetR;
      } catch {
        // ignore
      }
    }
  };

  const lockCurrentDiff = () => {
    const lv = leftVideoRef.current;
    const rv = rightVideoRef.current;
    if (!lv || !rv) return;
    const diff = Math.round((rv.currentTime - lv.currentTime) * 10) / 10;
    setOffsetSec(diff);
    setSynced(true);
  };

  const toggleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    if (bothVideos) {
      resumeRef.current = {
        leftT: leftVideoRef.current?.currentTime || currentTime,
        rightT: rightVideoRef.current?.currentTime || Math.max(0, currentTime + offsetSec),
        playing,
      };
    }
    if (pseudoFs) {
      setPseudoFs(false);
      return;
    }
    if (document.fullscreenElement === el) {
      await document.exitFullscreen().catch(() => {});
      return;
    }
    if (el.requestFullscreen) {
      try {
        await el.requestFullscreen();
        return;
      } catch {
        // fallback to CSS pseudo-fullscreen portal on mobile
      }
    }
    setPseudoFs(true);
  };

  const getPinchDist = (): number | null => {
    const pts = Array.from(activePointersRef.current.values());
    if (pts.length < 2) return null;
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  };

  const updateCurtainFromClientX = (clientX: number) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setCurtainPct(Math.max(0, Math.min(100, pct)));
  };

  const onStagePointerDown = (ev: ReactPointerEvent<HTMLDivElement>) => {
    // Let native <video controls> work when unlocked in side-by-side mode
    if (bothVideos && viewMode === 'side' && !synced && zoom <= 1) return;
    activePointersRef.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    setInteracting(true);
    try {
      ev.currentTarget.setPointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
    if (activePointersRef.current.size === 2) {
      draggingCurtainRef.current = false;
      pinchStartDistRef.current = getPinchDist();
      pinchStartZoomRef.current = zoom;
    } else if (activePointersRef.current.size === 1) {
      if (zoom > 1) {
        panStartRef.current = { x: ev.clientX, y: ev.clientY, panX: pan.x, panY: pan.y };
      } else if (viewMode === 'curtain' && !holdLeft) {
        draggingCurtainRef.current = true;
        updateCurtainFromClientX(ev.clientX);
      }
    }
  };

  const onStagePointerMove = (ev: ReactPointerEvent<HTMLDivElement>) => {
    if (draggingCurtainRef.current) {
      updateCurtainFromClientX(ev.clientX);
      return;
    }
    if (!activePointersRef.current.has(ev.pointerId)) return;
    activePointersRef.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });

    if (activePointersRef.current.size >= 2) {
      const dist = getPinchDist();
      if (dist && pinchStartDistRef.current && pinchStartDistRef.current > 10) {
        setZoomLevel(pinchStartZoomRef.current * (dist / pinchStartDistRef.current));
      }
      return;
    }
    if (zoom > 1 && stageRef.current) {
      const rect = stageRef.current.getBoundingClientRect();
      const dxPct = rect.width > 0 ? ((ev.clientX - panStartRef.current.x) / rect.width) * 100 : 0;
      const dyPct = rect.height > 0 ? ((ev.clientY - panStartRef.current.y) / rect.height) * 100 : 0;
      setPan(clampPan(panStartRef.current.panX + dxPct, panStartRef.current.panY + dyPct, zoom));
    }
  };

  const onStagePointerUp = (ev: ReactPointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(ev.pointerId);
    draggingCurtainRef.current = false;
    if (activePointersRef.current.size < 2) {
      pinchStartDistRef.current = null;
    }
    if (activePointersRef.current.size === 1) {
      const [rem] = Array.from(activePointersRef.current.values());
      panStartRef.current = { x: rem.x, y: rem.y, panX: pan.x, panY: pan.y };
    }
    if (activePointersRef.current.size === 0) {
      setInteracting(false);
    }
    if (ev.currentTarget.hasPointerCapture?.(ev.pointerId)) {
      try {
        ev.currentTarget.releasePointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const onCurtainDown = (ev: ReactPointerEvent<HTMLDivElement>) => {
    ev.stopPropagation();
    draggingCurtainRef.current = true;
    setInteracting(true);
    try {
      stageRef.current?.setPointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
  };

  const handleStageDoubleClick = () => {
    if (!canCurtain) return;
    setZoomLevel(zoom > 1.05 ? 1 : 2.5);
  };

  const zoomStyle = {
    transform: `translate(${pan.x}%, ${pan.y}%) scale(${zoom})`,
    transformOrigin: 'center center',
    transition: interacting ? 'none' : 'transform 120ms ease-out',
  };

  const handleLoadedMetadata = (side: 'left' | 'right', e: React.SyntheticEvent<HTMLVideoElement>) => {
    const v = e.currentTarget;
    const meta = {
      w: v.videoWidth || undefined,
      h: v.videoHeight || undefined,
      dur: Number.isFinite(v.duration) ? v.duration : undefined,
    };
    if (side === 'left') setLeftMeta(meta);
    else setRightMeta(meta);

    const targetT = side === 'left' ? resumeRef.current.leftT : resumeRef.current.rightT;
    if (targetT > 0) {
      try {
        v.currentTime = Math.min(v.duration || targetT, targetT);
      } catch {
        // ignore
      }
    } else if (v.paused && v.currentTime === 0) {
      try {
        v.currentTime = 0.01;
      } catch {
        // ignore
      }
    }
  };

  const stageHeightClass = isFullscreen
    ? 'flex-1 min-h-0'
    : bothVideos
    ? 'h-[260px] sm:h-[380px]'
    : 'h-[280px] sm:h-[400px]';
  const sideHeightClass = isFullscreen ? 'h-full min-h-0' : 'aspect-video max-h-[300px]';

  const renderBadgeSpecs = (item: DuplicateItem, w: number | null, h: number | null) => {
    const parts: string[] = [];
    if (w && h) parts.push(`${w}×${h}`);
    if (item.fps && item.fps > 0) parts.push(`${Math.round(item.fps)}fps`);
    return parts.join(' · ');
  };

  const renderDecisionCard = (item: DuplicateItem, idx: number, side: 'left' | 'right') => {
    const other = side === 'left' ? right : left;
    const checked = selectedPaths.has(item.path);
    const w = side === 'left' ? leftW : rightW;
    const h = side === 'left' ? leftH : rightH;
    const dur = side === 'left' ? leftDur : rightDur;
    const fps = side === 'left' ? leftFps : rightFps;
    const br = side === 'left' ? leftBr : rightBr;
    const sizeDiffPct =
      other && other.size > 0 && other.size !== item.size
        ? Math.round(((item.size - other.size) / other.size) * 100)
        : 0;

    return (
      <div
        className={`rounded-xl border p-2.5 sm:p-3 space-y-2 ${
          checked
            ? 'border-red-500/45 bg-red-500/[0.06]'
            : 'border-emerald-500/35 bg-emerald-500/[0.04]'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">
            <span className={side === 'left' ? 'text-sky-300' : 'text-violet-300'}>
              {side === 'left' ? leftLabel : rightLabel}
            </span>
            {item.suggested_keep && (
              <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-semibold normal-case text-emerald-300">
                {item.quality_reason || 'Melhor qualidade'}
              </span>
            )}
            {item.corrupted && (
              <span
                className="rounded bg-red-500/25 border border-red-500/40 px-1.5 py-0.5 text-[9px] font-semibold normal-case text-red-200"
                title={item.integrity_error || 'Arquivo corrompido'}
              >
                ⚠ Corrompido
              </span>
            )}
          </span>
          {sizeDiffPct !== 0 && (
            <span className="font-mono text-[10px] text-zinc-400">
              {sizeDiffPct > 0 ? `+${sizeDiffPct}%` : `${sizeDiffPct}%`} tam.
            </span>
          )}
        </div>
        {item.corrupted && item.integrity_error && (
          <div className="rounded-md bg-red-500/12 border border-red-500/25 px-2 py-1 text-[10px] text-red-200">
            {item.integrity_error}
          </div>
        )}

        {group.files.length > 2 && (
          <select
            className="input-dark py-1 text-[11px]"
            value={idx}
            onChange={(e) => onChangeSideIdx(side, Number(e.target.value))}
          >
            {group.files.map((gf, gi) => (
              <option key={gf.path} value={gi}>
                #{gi + 1} · {gf.name} ({formatBytes(gf.size)})
              </option>
            ))}
          </select>
        )}

        <div className="space-y-1 text-[11px]">
          <div className="truncate font-semibold text-zinc-100" title={item.name}>
            {item.name}
          </div>
          <div className="truncate font-mono text-[10px] text-zinc-500" title={item.path}>
            {item.path}
          </div>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[10px] text-zinc-400">
            <span className="text-zinc-200">{formatBytes(item.size)}</span>
            {w && h && (
              <span className="text-sky-300">
                {w}×{h}
              </span>
            )}
            {fps && (
              <span className={fps >= 50 ? 'text-emerald-300 font-semibold' : 'text-zinc-300'}>
                {fps} fps
              </span>
            )}
            {br && <span>{br}</span>}
            {item.codec && <span className="uppercase text-zinc-500">{item.codec}</span>}
            {dur > 0 && <span>{formatVideoDuration(dur)}</span>}
            {item.modified > 0 && <span>{formatShortDate(item.modified)}</span>}
          </div>
        </div>

        {!readOnlyDecisions && (
          <div className="space-y-1.5">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  if (checked) onTogglePath(item.path);
                }}
                className={`inline-flex items-center justify-center gap-1 rounded-lg border py-1.5 text-[11px] font-medium transition ${
                  !checked
                    ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                    : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <Check className="h-3.5 w-3.5" />
                Manter
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!checked) onTogglePath(item.path);
                }}
                className={`inline-flex items-center justify-center gap-1 rounded-lg border py-1.5 text-[11px] font-medium transition ${
                  checked
                    ? 'border-red-500/45 bg-red-500/20 text-red-300'
                    : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <Trash2 className="h-3.5 w-3.5" />
                {onDeleteNow ? 'Marcar' : 'Apagar'}
              </button>
            </div>
            {onDeleteNow && (
              <button
                type="button"
                onClick={() => setDeleteTarget(item)}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/12 py-1.5 text-[11px] font-semibold text-red-200 hover:bg-red-500/22 transition"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Apagar agora
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderFallbackNonMediaCard = (item: DuplicateItem, side: 'left' | 'right') => (
    <div className="relative aspect-[4/3] w-full overflow-hidden rounded-lg bg-black/70 flex items-center justify-center">
      {item.is_image || item.is_video ? (
        <img
          src={item.is_image ? streamUrlFor(item) : thumbUrlFor(item, true)}
          alt={item.name}
          className="h-full w-full object-contain"
        />
      ) : (
        <Copy className="h-8 w-8 text-zinc-500" />
      )}
      <span className="preserve-dark pointer-events-none absolute top-2 right-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
        {side === 'left' ? 'ESQ.' : 'DIR.'}
      </span>
    </div>
  );

  const modalBody = (
    <div
      className={`fixed inset-0 flex items-center justify-center bg-black/85 backdrop-blur-md ${
        pseudoFs ? 'z-[95] p-0' : 'z-[70] p-2 sm:p-4'
      }`}
      onClick={() => {
        if (!pseudoFs) onClose();
      }}
    >
      <div
        ref={containerRef}
        onClick={(e) => e.stopPropagation()}
        className={`glass-card w-full flex flex-col ${
          pseudoFs
            ? 'preserve-dark h-[100dvh] max-w-none rounded-none border-0 bg-[#06080D] p-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-2'
            : nativeFs
            ? 'preserve-dark h-[100dvh] max-w-none rounded-none border-0 bg-[#06080D] p-4 space-y-2.5'
            : 'max-w-5xl max-h-[94dvh] overflow-y-auto overscroll-contain p-3 sm:p-5 space-y-3'
        }`}
      >
        {/* Header */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Columns2 className="h-4 w-4 text-sky-400 shrink-0" />
            <h4 className="text-sm font-semibold text-zinc-100 truncate">
              {bothVideos ? 'Comparação sincronizada de vídeos' : 'Comparação visual'}
            </h4>
            <span className="rounded-full border border-violet-500/30 bg-violet-500/15 px-2 py-0.5 font-mono text-[10px] text-violet-200">
              {group.match_subtype === 'clip_match'
                ? `Corte · ~${group.similarity_pct ?? 90}%`
                : isVisualGroup
                ? `~${group.similarity_pct ?? 90}% similar`
                : 'SHA-256 exato'}
            </span>
            {group.visual_detail && (
              <span className="rounded-full border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 text-[10px] text-zinc-300">
                {group.visual_detail}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {canCurtain && (
              <div className="inline-flex rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => switchViewMode('curtain')}
                  className={`rounded-md px-2 py-1 font-medium transition ${
                    viewMode === 'curtain'
                      ? 'bg-violet-500/25 text-violet-200'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  Cortina
                </button>
                <button
                  type="button"
                  onClick={() => switchViewMode('side')}
                  className={`rounded-md px-2 py-1 font-medium transition ${
                    viewMode === 'side'
                      ? 'bg-violet-500/25 text-violet-200'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  Lado a lado
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={toggleFullscreen}
              className="btn-secondary py-1 px-2 text-xs"
              title={isFullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
            >
              {isFullscreen ? (
                <Minimize className="h-3.5 w-3.5" />
              ) : (
                <Maximize className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                if (pseudoFs) setPseudoFs(false);
                else onClose();
              }}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
              aria-label="Fechar comparador"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Summary diff strip */}
        {!isFullscreen && (
          <div className="shrink-0 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-[11px] font-mono text-zinc-300">
            <span>
              Res.:{' '}
              <strong className="text-zinc-100">
                {leftW && leftH ? `${leftW}×${leftH}` : '—'}
              </strong>{' '}
              vs{' '}
              <strong className="text-zinc-100">
                {rightW && rightH ? `${rightW}×${rightH}` : '—'}
              </strong>
            </span>
            {bothVideos && (leftFps || rightFps) && (
              <span>
                FPS:{' '}
                <strong
                  className={
                    leftFps && rightFps && leftFps > rightFps
                      ? 'text-emerald-300'
                      : 'text-zinc-100'
                  }
                >
                  {leftFps ? `${leftFps}` : '—'}
                </strong>{' '}
                vs{' '}
                <strong
                  className={
                    leftFps && rightFps && rightFps > leftFps
                      ? 'text-emerald-300'
                      : 'text-zinc-100'
                  }
                >
                  {rightFps ? `${rightFps}` : '—'}
                </strong>
              </span>
            )}
            {bothVideos && (leftBr || rightBr) && (
              <span>
                Bitrate: <strong className="text-zinc-100">{leftBr || '—'}</strong> vs{' '}
                <strong className="text-zinc-100">{rightBr || '—'}</strong>
              </span>
            )}
            <span>
              Tamanho: <strong className="text-zinc-100">{formatBytes(left.size)}</strong> vs{' '}
              <strong className="text-zinc-100">{formatBytes(right.size)}</strong>
            </span>
            {bothVideos && (
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <span>
                  Duração:{' '}
                  <strong className="text-zinc-100">
                    {leftDur > 0 ? formatVideoDuration(leftDur) : '—'}
                  </strong>{' '}
                  vs{' '}
                  <strong className="text-zinc-100">
                    {rightDur > 0 ? formatVideoDuration(rightDur) : '—'}
                  </strong>
                </span>
                {Math.abs(durDiff) >= 0.4 && (
                  <span className="rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-sans font-medium text-amber-200">
                    Δ {durDiff > 0 ? '+' : ''}
                    {durDiff.toFixed(1)}s {group.match_subtype === 'clip_match' ? '(corte detectado)' : '(possível vinheta/corte)'}
                  </span>
                )}
              </span>
            )}
            {bothVideos && group.match_subtype === 'clip_match' && Math.abs(offsetSec) >= 0.5 && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-sans font-medium text-emerald-300">
                <span>Alinhado em {fmtSec(Math.abs(offsetSec))}</span>
                <button
                  type="button"
                  onClick={() => applyOffset(0)}
                  className="underline hover:text-white"
                >
                  Zerar
                </button>
              </span>
            )}
          </div>
        )}

        {/* Toolbar: Zoom presets + Hold-to-compare A/B + Video inspection controls */}
        {canCurtain && (
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-1.5 text-xs">
            <div className="inline-flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-white/[0.03] p-0.5">
              <ZoomIn className="h-3 w-3 text-zinc-400 mx-1 hidden sm:inline" />
              <button
                type="button"
                onClick={() => setZoomLevel(zoom - 0.5)}
                className="rounded px-1.5 py-0.5 text-zinc-300 hover:bg-white/[0.08]"
                title="Reduzir zoom"
              >
                <Minus className="h-3 w-3" />
              </button>
              {ZOOM_PRESETS.map((zl) => (
                <button
                  key={zl}
                  type="button"
                  onClick={() => setZoomLevel(zl)}
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] transition ${
                    Math.abs(zoom - zl) < 0.08
                      ? 'bg-sky-500/25 text-sky-200'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  {zl}×
                </button>
              ))}
              <button
                type="button"
                onClick={() => setZoomLevel(zoom + 0.5)}
                className="rounded px-1.5 py-0.5 text-zinc-300 hover:bg-white/[0.08]"
                title="Aumentar zoom"
              >
                <Plus className="h-3 w-3" />
              </button>
              <span className="px-1.5 font-mono text-[10px] text-sky-200">
                {zoom.toFixed(1)}×
              </span>
              {zoom > 1 && (
                <button
                  type="button"
                  onClick={() => setZoomLevel(1)}
                  className="rounded px-1 py-0.5 text-zinc-400 hover:text-zinc-100"
                  title="Resetar zoom"
                >
                  <RotateCcw className="h-3 w-3" />
                </button>
              )}
            </div>

            {viewMode === 'curtain' && (
              <button
                type="button"
                onPointerDown={() => setHoldLeft(true)}
                onPointerUp={() => setHoldLeft(false)}
                onPointerLeave={() => setHoldLeft(false)}
                onPointerCancel={() => setHoldLeft(false)}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium select-none touch-none transition ${
                  holdLeft
                    ? 'border-amber-400/50 bg-amber-500/20 text-amber-200'
                    : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.08]'
                }`}
                title="Segure para ver 100% da cópia esquerda e solte para comparar"
              >
                <Eye className="h-3 w-3" />
                <span>{holdLeft ? 'Vendo Esq.' : 'Segurar Esq.'}</span>
              </button>
            )}
          </div>
        )}

        {/* Stage */}
        {canCurtain && viewMode === 'curtain' ? (
          <div className={isFullscreen ? 'flex-1 min-h-0 flex flex-col gap-1.5' : 'space-y-1.5'}>
            <div
              ref={stageRef}
              onDoubleClick={handleStageDoubleClick}
              onPointerDown={onStagePointerDown}
              onPointerMove={onStagePointerMove}
              onPointerUp={onStagePointerUp}
              onPointerCancel={onStagePointerUp}
              className={`relative w-full overflow-hidden rounded-xl border border-white/[0.12] bg-black select-none touch-none ${stageHeightClass} ${
                zoom > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-ew-resize'
              }`}
            >
              {/* Left layer */}
              <div className="absolute inset-0 bg-black overflow-hidden">
                {bothVideos ? (
                  <video
                    ref={leftVideoRef}
                    src={streamUrlFor(left)}
                    poster={thumbUrlFor(left, false)}
                    playsInline
                    preload="auto"
                    muted={audioSide !== 'left'}
                    onLoadedMetadata={(e) => handleLoadedMetadata('left', e)}
                    onError={() => setLeftErr(true)}
                    onEnded={() => {
                      if (synced) {
                        setPlaying(false);
                        resumeRef.current.playing = false;
                      }
                    }}
                    className="h-full w-full object-contain pointer-events-none"
                    style={zoomStyle}
                  />
                ) : (
                  <img
                    src={streamUrlFor(left)}
                    alt={left.name}
                    draggable={false}
                    className="h-full w-full object-contain pointer-events-none"
                    style={zoomStyle}
                  />
                )}
                {leftErr && (
                  <div className="absolute inset-0 flex items-center justify-center bg-black/90 p-4 text-center text-xs text-red-300">
                    Erro ao carregar vídeo esquerdo.
                  </div>
                )}
              </div>

              {/* Right layer clipped by curtain */}
              <div
                className="absolute inset-0 bg-black overflow-hidden"
                style={{ clipPath: `inset(0 0 0 ${effectiveCurtain}%)` }}
              >
                {bothVideos ? (
                  <video
                    ref={rightVideoRef}
                    src={streamUrlFor(right)}
                    poster={thumbUrlFor(right, false)}
                    playsInline
                    preload="auto"
                    muted={audioSide !== 'right'}
                    onLoadedMetadata={(e) => handleLoadedMetadata('right', e)}
                    onError={() => setRightErr(true)}
                    className="h-full w-full object-contain pointer-events-none"
                    style={zoomStyle}
                  />
                ) : (
                  <img
                    src={streamUrlFor(right)}
                    alt={right.name}
                    draggable={false}
                    className="h-full w-full object-contain pointer-events-none"
                    style={zoomStyle}
                  />
                )}
                {rightErr && (
                  <div className="absolute inset-0 flex items-center justify-center bg-black/90 p-4 text-center text-xs text-amber-300">
                    Erro ao carregar vídeo direito.
                  </div>
                )}
              </div>

              {/* Wide thumb-friendly draggable curtain handle */}
              {!holdLeft && (
                <div
                  role="slider"
                  tabIndex={0}
                  aria-label="Posição da cortina"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(effectiveCurtain)}
                  onPointerDown={onCurtainDown}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowLeft') setCurtainPct((p) => Math.max(0, p - 4));
                    if (e.key === 'ArrowRight') setCurtainPct((p) => Math.min(100, p + 4));
                  }}
                  className="absolute top-0 bottom-0 z-20 -ml-[22px] w-11 cursor-ew-resize flex items-center justify-center touch-none focus:outline-none"
                  style={{ left: `${effectiveCurtain}%` }}
                  title="Arraste para comparar"
                >
                  <div className="h-full w-0.5 bg-white/90 shadow" />
                  <div className="absolute flex h-8 w-8 items-center justify-center rounded-full border border-white/85 bg-black/80 text-xs font-bold text-white shadow-lg">
                    ⇆
                  </div>
                </div>
              )}

              <span className="preserve-dark pointer-events-none absolute top-2 left-2 z-10 rounded-md bg-black/75 px-2 py-0.5 font-mono text-[10px] text-white">
                ESQ.{renderBadgeSpecs(left, leftW, leftH) ? ` · ${renderBadgeSpecs(left, leftW, leftH)}` : ''}
              </span>
              {!holdLeft && (
                <span className="preserve-dark pointer-events-none absolute top-2 right-2 z-10 rounded-md bg-violet-600/85 px-2 py-0.5 font-mono text-[10px] text-white">
                  DIR.{renderBadgeSpecs(right, rightW, rightH) ? ` · ${renderBadgeSpecs(right, rightW, rightH)}` : ''}
                </span>
              )}
              <span className="preserve-dark pointer-events-none absolute bottom-2 left-2 z-10 rounded-md bg-black/65 px-2 py-0.5 text-[10px] text-zinc-200">
                {zoom > 1 ? `${zoom.toFixed(1)}× · arraste p/ mover` : 'Arraste p/ comparar · pinça p/ zoom'}
              </span>
            </div>

            {/* Coarse slider for effortless mobile thumb scrubbing */}
            <div className="shrink-0 py-0.5">
              <input
                type="range"
                min={0}
                max={100}
                step={0.5}
                value={effectiveCurtain}
                onChange={(e) => {
                  setHoldLeft(false);
                  setCurtainPct(Number(e.target.value));
                }}
                className="w-full h-6 accent-violet-400 cursor-pointer"
                aria-label="Controle deslizante da cortina"
              />
            </div>
          </div>
        ) : canCurtain && viewMode === 'side' ? (
          <div
            ref={stageRef}
            onDoubleClick={handleStageDoubleClick}
            onPointerDown={onStagePointerDown}
            onPointerMove={onStagePointerMove}
            onPointerUp={onStagePointerUp}
            onPointerCancel={onStagePointerUp}
            className={`${
              isFullscreen
                ? 'flex-1 min-h-0 grid grid-cols-1 sm:grid-cols-2 grid-rows-2 sm:grid-rows-1 gap-2'
                : 'grid grid-cols-1 sm:grid-cols-2 gap-2.5'
            } select-none ${zoom > 1 || isFullscreen ? 'touch-none' : 'touch-pan-y'} ${
              zoom > 1 ? 'cursor-grab active:cursor-grabbing' : ''
            }`}
          >
            {bothVideos ? (
              <>
                <div className={`relative w-full overflow-hidden rounded-xl bg-black ${sideHeightClass}`}>
                  <video
                    ref={leftVideoRef}
                    src={streamUrlFor(left)}
                    poster={thumbUrlFor(left, false)}
                    playsInline
                    preload="auto"
                    muted={audioSide !== 'left'}
                    controls={!synced && zoom <= 1}
                    onLoadedMetadata={(e) => handleLoadedMetadata('left', e)}
                    onError={() => setLeftErr(true)}
                    onEnded={() => {
                      if (synced) {
                        setPlaying(false);
                        resumeRef.current.playing = false;
                      }
                    }}
                    className={`h-full w-full object-contain ${zoom > 1 ? 'pointer-events-none' : ''}`}
                    style={zoomStyle}
                  />
                  <span className="preserve-dark pointer-events-none absolute top-2 left-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
                    ESQ.{renderBadgeSpecs(left, leftW, leftH) ? ` · ${renderBadgeSpecs(left, leftW, leftH)}` : ''}
                  </span>
                </div>
                <div className={`relative w-full overflow-hidden rounded-xl bg-black ${sideHeightClass}`}>
                  <video
                    ref={rightVideoRef}
                    src={streamUrlFor(right)}
                    poster={thumbUrlFor(right, false)}
                    playsInline
                    preload="auto"
                    muted={audioSide !== 'right'}
                    controls={!synced && zoom <= 1}
                    onLoadedMetadata={(e) => handleLoadedMetadata('right', e)}
                    onError={() => setRightErr(true)}
                    className={`h-full w-full object-contain ${zoom > 1 ? 'pointer-events-none' : ''}`}
                    style={zoomStyle}
                  />
                  <span className="preserve-dark pointer-events-none absolute top-2 left-2 rounded-md bg-violet-600/85 px-1.5 py-0.5 font-mono text-[10px] text-white">
                    DIR.{renderBadgeSpecs(right, rightW, rightH) ? ` · ${renderBadgeSpecs(right, rightW, rightH)}` : ''}
                  </span>
                </div>
              </>
            ) : (
              <>
                <div className={`relative w-full overflow-hidden rounded-xl bg-black ${sideHeightClass}`}>
                  <img
                    src={streamUrlFor(left)}
                    alt={left.name}
                    draggable={false}
                    className="h-full w-full object-contain pointer-events-none"
                    style={zoomStyle}
                  />
                  <span className="preserve-dark pointer-events-none absolute top-2 left-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
                    ESQ.{leftW && leftH ? ` · ${leftW}×${leftH}` : ''}
                  </span>
                </div>
                <div className={`relative w-full overflow-hidden rounded-xl bg-black ${sideHeightClass}`}>
                  <img
                    src={streamUrlFor(right)}
                    alt={right.name}
                    draggable={false}
                    className="h-full w-full object-contain pointer-events-none"
                    style={zoomStyle}
                  />
                  <span className="preserve-dark pointer-events-none absolute top-2 left-2 rounded-md bg-violet-600/85 px-1.5 py-0.5 font-mono text-[10px] text-white">
                    DIR.{rightW && rightH ? ` · ${rightW}×${rightH}` : ''}
                  </span>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {renderFallbackNonMediaCard(left, 'left')}
            {renderFallbackNonMediaCard(right, 'right')}
          </div>
        )}

        {/* Synchronized video controls */}
        {bothVideos && (
          <div className="shrink-0 rounded-xl border border-white/[0.1] bg-white/[0.03] p-2.5 sm:p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={handlePlayPause}
                className="btn-primary py-1.5 px-3 text-xs"
              >
                {playing ? (
                  <Pause className="h-3.5 w-3.5 fill-current" />
                ) : (
                  <Play className="h-3.5 w-3.5 fill-current" />
                )}
                <span>{playing ? 'Pausar' : 'Play'}</span>
              </button>
              <button
                type="button"
                onClick={() => stepFrame(-0.1)}
                className="btn-secondary py-1.5 px-2 text-xs"
                title="Voltar quadro (-0.1s)"
              >
                <StepBack className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => stepFrame(0.1)}
                className="btn-secondary py-1.5 px-2 text-xs"
                title="Avançar quadro (+0.1s)"
              >
                <StepForward className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={cycleSpeed}
                className="btn-secondary py-1.5 px-2 font-mono text-[11px] text-emerald-300"
                title="Alternar velocidade (1× / 0.5× / 0.25×)"
              >
                {speed}×
              </button>
              <button
                type="button"
                onClick={() => handleSeek(Math.max(0, currentTime - 5))}
                className="btn-secondary py-1.5 px-2 text-xs"
                title="Voltar 5 segundos"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">-5s</span>
              </button>
              <button
                type="button"
                onClick={() => handleSeek(currentTime + 5)}
                className="btn-secondary py-1.5 px-2 text-xs"
                title="Avançar 5 segundos"
              >
                <RotateCw className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">+5s</span>
              </button>

              <div className="inline-flex rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5 text-[11px] ml-auto">
                {(
                  [
                    { id: 'mute', label: 'Mudo', icon: VolumeX },
                    { id: 'left', label: 'Áudio Esq.', icon: Volume2 },
                    { id: 'right', label: 'Áudio Dir.', icon: Volume2 },
                  ] as const
                ).map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setAudioSide(id)}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition ${
                      audioSide === id
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    <Icon className="h-3 w-3" />
                    <span className="hidden sm:inline">{label}</span>
                    <span className="sm:hidden">
                      {id === 'mute' ? 'Off' : id === 'left' ? 'E' : 'D'}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {maxDur > 0 && (
              <div className="flex items-center gap-2.5">
                <span className="w-10 text-right font-mono text-[10px] text-zinc-400">
                  {fmtSec(currentTime)}
                </span>
                <input
                  type="range"
                  min={0}
                  max={Math.max(1, leftDur || maxDur)}
                  step={0.1}
                  value={Math.min(currentTime, Math.max(1, leftDur || maxDur))}
                  onChange={(e) => handleSeek(Number(e.target.value))}
                  className="flex-1 h-6 accent-emerald-400 cursor-pointer"
                />
                <span className="w-10 font-mono text-[10px] text-zinc-400">
                  {fmtSec(leftDur || maxDur)}
                </span>
              </div>
            )}

            {/* Intro / Vinheta sync & offset controls */}
            {!isFullscreen && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.07] text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSynced((s) => !s)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 font-medium transition ${
                      synced
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                    }`}
                  >
                    {synced ? <Link2 className="h-3 w-3" /> : <Unlink2 className="h-3 w-3" />}
                    <span>{synced ? 'Sincronizado' : 'Livre (ajuste manual)'}</span>
                  </button>
                  {!synced && (
                    <button
                      type="button"
                      onClick={lockCurrentDiff}
                      className="btn-secondary py-1 px-2.5 text-[11px] border-sky-500/35 text-sky-300"
                    >
                      Travar diferença atual
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  <SlidersHorizontal className="h-3 w-3 text-zinc-500 mr-0.5" />
                  <span className="text-zinc-400 mr-1">
                    Desloc. Dir.:{' '}
                    <strong className="font-mono text-zinc-100">
                      {offsetSec > 0 ? `+${offsetSec.toFixed(1)}s` : `${offsetSec.toFixed(1)}s`}
                    </strong>
                  </span>
                  {[-5, -1, 0, 1, 5].map((delta) => (
                    <button
                      key={delta}
                      type="button"
                      onClick={() => applyOffset(delta === 0 ? 0 : offsetSec + delta)}
                      className="rounded-md border border-white/[0.1] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-zinc-200 hover:bg-white/[0.1]"
                    >
                      {delta === 0 ? '0s' : `${delta > 0 ? '+' : ''}${delta}s`}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Decision cards */}
        {!isFullscreen && (
          <div className="space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {renderDecisionCard(left, leftIdx, 'left')}
              {renderDecisionCard(right, rightIdx, 'right')}
            </div>
            {readOnlyDecisions && (
              <div className="flex justify-end">
                <button type="button" onClick={onClose} className="btn-secondary text-xs">
                  Fechar e resolver conflito
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  const confirmModalEl = (
    <ConfirmModal
      open={Boolean(deleteTarget)}
      variant="danger"
      title={trashEnabled ? 'Remover arquivo duplicado?' : 'Apagar arquivo duplicado?'}
      description={
        trashEnabled
          ? 'Você pode enviá-lo para a Lixeira (recuperável) ou apagar permanentemente agora.'
          : 'A Lixeira está desativada. Este arquivo será removido permanentemente.'
      }
      details={
        deleteTarget
          ? [
              { label: 'Nome', value: deleteTarget.name },
              { label: 'Tamanho', value: formatBytes(deleteTarget.size) },
              ...(deleteTarget.width && deleteTarget.height
                ? [
                    {
                      label: 'Resolução',
                      value: `${deleteTarget.width}×${deleteTarget.height}${
                        deleteTarget.fps ? ` · ${Math.round(deleteTarget.fps)} fps` : ''
                      }`,
                    },
                  ]
                : []),
              { label: 'Caminho', value: deleteTarget.path },
            ]
          : []
      }
      showPermanentOption={trashEnabled}
      defaultPermanent={!trashEnabled}
      trashDays={trashDays}
      confirmLabel={trashEnabled ? 'Mover para a Lixeira' : 'Apagar agora'}
      loading={deletingNow}
      onConfirm={async ({ permanent }) => {
        if (!deleteTarget || !onDeleteNow) return;
        setDeletingNow(true);
        try {
          await onDeleteNow(deleteTarget, permanent);
          setDeleteTarget(null);
        } finally {
          setDeletingNow(false);
        }
      }}
      onCancel={() => !deletingNow && setDeleteTarget(null)}
    />
  );

  if (pseudoFs && typeof document !== 'undefined') {
    return (
      <>
        {createPortal(modalBody, document.body)}
        {confirmModalEl}
      </>
    );
  }
  return (
    <>
      {modalBody}
      {confirmModalEl}
    </>
  );
}
