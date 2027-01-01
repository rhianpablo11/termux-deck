import {
  lazy,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  Suspense,
  TouchEvent as ReactTouchEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  Check,
  Compass,
  Glasses,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  Search,
  Sparkles,
  Subtitles,
  Volume2,
  VolumeX,
  Wand2,
  X,
  ZoomIn,
} from 'lucide-react';
import type { OnlineSubtitleCandidate, SubtitleTrack } from '../lib/types';
import { detectVrFromTitle } from '../lib/vr';
import type { VrGyroStatus, VrProjection } from './VrVideoCanvas';
import {
  fetchVideoPreviewAsset,
  getCachedPreviewAsset,
  PreviewAsset,
  spriteFrameStyle,
} from './VideoHoverThumb';

const VrVideoCanvas = lazy(() =>
  import('./VrVideoCanvas').then((m) => ({ default: m.VrVideoCanvas }))
);

const VR_PROJECTIONS: { id: VrProjection; label: string }[] = [
  { id: '180-sbs', label: '180° SBS' },
  { id: '360-mono', label: '360°' },
  { id: '360-tb', label: '360° TB' },
  { id: '360-sbs', label: '360° SBS' },
];

async function requestGyroPermissionInline(): Promise<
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

interface Props {
  src: string;
  title?: string;
  previewUrl?: string | null;
  compatMode?: boolean;
  compatStart?: number;
  externalDuration?: number;
  onCompatSeek?: (seconds: number) => void;
  onError?: () => void;
  onTimeChange?: (seconds: number) => void;
  subtitles?: SubtitleTrack[];
  getSubtitleVttUrl?: (track: SubtitleTrack, offsetMs: number) => string;
  onSearchOnlineSubtitles?: (lang: string) => Promise<OnlineSubtitleCandidate[]>;
  onDownloadOnlineSubtitle?: (candidate: OnlineSubtitleCandidate) => Promise<void>;
  onUpscaleSegment?: (startSec: number, endSec: number) => void;
  detectedVrProjection?: VrProjection | null;
  initialTime?: number;
  onSaveProgress?: (
    position: number,
    duration: number,
    opts?: { ended?: boolean; keepalive?: boolean }
  ) => void;
}

type MenuKind = null | 'speed' | 'zoom' | 'subtitles' | 'enhance';
type EnhancePreset = 'off' | 'soft' | 'strong' | 'vivid';
type SubSize = 'sm' | 'md' | 'lg';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const ZOOM_PRESETS: { label: string; fit: 'contain' | 'cover'; zoom: number }[] = [
  { label: 'Ajustar (Fit)', fit: 'contain', zoom: 1 },
  { label: 'Preencher (Fill)', fit: 'cover', zoom: 1 },
  { label: 'Cinema 1.25×', fit: 'cover', zoom: 1.25 },
  { label: 'Cinema 1.35×', fit: 'cover', zoom: 1.35 },
  { label: 'Zoom 1.5×', fit: 'cover', zoom: 1.5 },
  { label: 'Zoom 1.75×', fit: 'cover', zoom: 1.75 },
  { label: 'Zoom 2.0×', fit: 'cover', zoom: 2.0 },
  { label: 'Zoom 2.5×', fit: 'cover', zoom: 2.5 },
];
const ENHANCE_PRESETS: { id: EnhancePreset; label: string; desc: string; filter?: string }[] = [
  { id: 'off', label: 'Original', desc: 'Sem filtros' },
  {
    id: 'soft',
    label: 'Nitidez Suave',
    desc: 'Realça detalhes sem ruído',
    filter: 'url(#deck-sharp-soft) contrast(1.04)',
  },
  {
    id: 'strong',
    label: 'Cinema HD+',
    desc: 'Nitidez + contraste p/ zoom',
    filter: 'url(#deck-sharp-strong) contrast(1.08) saturate(1.08)',
  },
  {
    id: 'vivid',
    label: 'Vívido HDR',
    desc: 'Cores e brilho aprimorados',
    filter: 'contrast(1.12) saturate(1.22) brightness(1.03)',
  },
];
const VOL_KEY = 'termux_deck_player_vol';
const MUTE_KEY = 'termux_deck_player_muted';
const ENHANCE_KEY = 'termux_deck_player_enhance';
const SUB_SIZE_KEY = 'termux_deck_player_subsize';

function loadSavedEnhance(): EnhancePreset {
  try {
    const raw = localStorage.getItem(ENHANCE_KEY);
    if (raw === 'off' || raw === 'soft' || raw === 'strong' || raw === 'vivid') return raw;
  } catch {
    // ignore
  }
  return 'off';
}

function loadSavedSubSize(): SubSize {
  try {
    const raw = localStorage.getItem(SUB_SIZE_KEY);
    if (raw === 'sm' || raw === 'md' || raw === 'lg') return raw;
  } catch {
    // ignore
  }
  return 'md';
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function loadSavedVolume(): number {
  try {
    const raw = Number(localStorage.getItem(VOL_KEY));
    if (Number.isFinite(raw) && raw >= 0 && raw <= 1) return raw;
  } catch {
    // ignore
  }
  return 1;
}

function loadSavedMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

export function DeckVideoPlayer({
  src,
  title,
  previewUrl,
  compatMode = false,
  compatStart = 0,
  externalDuration = 0,
  onCompatSeek,
  onError,
  onTimeChange,
  subtitles = [],
  getSubtitleVttUrl,
  onSearchOnlineSubtitles,
  onDownloadOnlineSubtitle,
  onUpscaleSegment,
  detectedVrProjection = null,
  initialTime = 0,
  onSaveProgress,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const zoomFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTapRef = useRef<{ time: number; side: 'left' | 'center' | 'right' } | null>(null);
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTouchTimeRef = useRef<number>(0);
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const pinchRef = useRef<{ startDist: number; startZoom: number } | null>(null);
  const panDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);
  const wasPinchingRef = useRef(false);
  const zoomRef = useRef(1);
  const isTouchDeviceRef = useRef(false);
  const playAttemptedSrcRef = useRef<string | null>(null);
  const playingRef = useRef(false);
  const draggingRef = useRef(false);
  const menuOpenRef = useRef(false);
  const bufferingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const loadingRef = useRef(false);
  const mountedRef = useRef(true);
  const autoSelectedSubForRef = useRef<string | null>(null);
  const resumedAppliedRef = useRef(false);
  const resumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestTimeRef = useRef(0);
  const latestDurRef = useRef(0);
  const lastSavedTimeRef = useRef(0);
  const lastSavedAtRef = useRef(0);
  const onSaveProgressRef = useRef(onSaveProgress);
  onSaveProgressRef.current = onSaveProgress;
  const [resumeBanner, setResumeBanner] = useState<number | null>(null);

  const flushProgress = useCallback(
    (force = false, ended = false, keepalive = false) => {
      const cb = onSaveProgressRef.current;
      if (!cb) return;
      const pos = latestTimeRef.current;
      const dur = latestDurRef.current;
      if (dur <= 0) return;
      if (!ended && pos < 3) return;
      const now = Date.now();
      if (
        !force &&
        (now - lastSavedAtRef.current < 5000 ||
          Math.abs(pos - lastSavedTimeRef.current) < 2)
      ) {
        return;
      }
      lastSavedAtRef.current = now;
      lastSavedTimeRef.current = pos;
      try {
        cb(ended ? dur : pos, dur, { ended, keepalive });
      } catch {
        // ignore callback errors
      }
    },
    []
  );

  useEffect(() => {
    resumedAppliedRef.current = false;
    setResumeBanner(null);
    latestTimeRef.current = compatMode ? compatStart : 0;
    lastSavedTimeRef.current = compatMode ? compatStart : 0;
    lastSavedAtRef.current = 0;
  }, [src, compatMode, compatStart]);

  useEffect(() => {
    const onPageHide = () => flushProgress(true, false, true);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current);
      flushProgress(true, false, true);
    };
  }, [flushProgress]);

  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [localTime, setLocalTime] = useState(0);
  const [localDuration, setLocalDuration] = useState(0);
  const [bufferedPct, setBufferedPct] = useState(0);
  const [volume, setVolume] = useState<number>(() => loadSavedVolume());
  const [muted, setMuted] = useState<boolean>(() => loadSavedMuted());
  const [autoplayMutedNotice, setAutoplayMutedNotice] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [openMenu, setOpenMenu] = useState<MenuKind>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [skipFlash, setSkipFlash] = useState<{ label: string; side: 'left' | 'right' } | null>(null);
  const [fitMode, setFitMode] = useState<'contain' | 'cover'>('contain');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [zoomFlash, setZoomFlash] = useState<string | null>(null);
  const [enhance, setEnhance] = useState<EnhancePreset>(() => loadSavedEnhance());

  // Modo VR (180° / 360° / Óculos Cardboard) — auto-detectado por metadados/nome + fallback manual
  const autoVrProjection = detectedVrProjection || detectVrFromTitle(title);
  const [vrMode, setVrMode] = useState<boolean>(() => Boolean(autoVrProjection));
  const [vrProjection, setVrProjection] = useState<VrProjection>(() => autoVrProjection || '360-mono');
  const [vrStereoSplit, setVrStereoSplit] = useState(false);
  const [vrGyroEnabled, setVrGyroEnabled] = useState(false);
  const [vrGyroStatus, setVrGyroStatus] = useState<VrGyroStatus>({ state: 'off' });
  const [vrRecenterNonce, setVrRecenterNonce] = useState(0);
  const vrAutoAppliedRef = useRef<string | null>(null);

  useEffect(() => {
    const sig = `${src}:${detectedVrProjection || ''}`;
    if (vrAutoAppliedRef.current === sig) return;
    const detected = detectedVrProjection || detectVrFromTitle(title);
    if (detected) {
      vrAutoAppliedRef.current = sig;
      setVrProjection(detected);
      setVrMode(true);
    } else if (!vrAutoAppliedRef.current?.startsWith(`${src}:`)) {
      vrAutoAppliedRef.current = sig;
      setVrMode(false);
      setVrStereoSplit(false);
      setVrGyroEnabled(false);
    }
  }, [src, detectedVrProjection, title]);

  const handleToggleVrGyro = useCallback(async () => {
    if (vrGyroEnabled) {
      setVrGyroEnabled(false);
      setVrGyroStatus({ state: 'off' });
      return;
    }
    const perm = await requestGyroPermissionInline();
    if (perm === 'granted') {
      setVrGyroEnabled(true);
    } else if (perm === 'insecure') {
      setVrGyroEnabled(false);
      setVrGyroStatus({
        state: 'insecure',
        message: 'Giroscópio requer HTTPS (arraste para girar).',
      });
    } else if (perm === 'denied') {
      setVrGyroEnabled(false);
      setVrGyroStatus({
        state: 'denied',
        message: 'Permissão de giroscópio negada.',
      });
    } else {
      setVrGyroEnabled(false);
      setVrGyroStatus({
        state: 'unsupported',
        message: 'Giroscópio indisponível (use arraste).',
      });
    }
  }, [vrGyroEnabled]);

  // Legendas
  const [activeSubId, setActiveSubId] = useState<string | null>(null);
  const [subOffsetMs, setSubOffsetMs] = useState(0);
  const [subSize, setSubSize] = useState<SubSize>(() => loadSavedSubSize());
  const [onlineLang, setOnlineLang] = useState<'pob' | 'eng'>('pob');
  const [onlineSearching, setOnlineSearching] = useState(false);
  const [onlineResults, setOnlineResults] = useState<OnlineSubtitleCandidate[] | null>(null);
  const [onlineDownloadingId, setOnlineDownloadingId] = useState<string | null>(null);
  const [onlineErr, setOnlineErr] = useState('');

  // Sprite preview state
  const [asset, setAsset] = useState<PreviewAsset | null>(() =>
    previewUrl ? getCachedPreviewAsset(previewUrl) ?? null : null
  );
  const [loadingAsset, setLoadingAsset] = useState(false);
  const [failedAsset, setFailedAsset] = useState(false);
  const [hoverPct, setHoverPct] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);

  // Marcador discreto A -> B (sob demanda: inicia sempre fechado e fecha ao trocar de vídeo)
  const [abEnabled, setAbEnabled] = useState<boolean>(false);
  const [markA, setMarkA] = useState<number | null>(null);
  const [markB, setMarkB] = useState<number | null>(null);

  useEffect(() => {
    setAbEnabled(false);
    setMarkA(null);
    setMarkB(null);
  }, [src]);

  const toggleAbTool = () => {
    setAbEnabled((prev) => {
      const next = !prev;
      if (!next) {
        setMarkA(null);
        setMarkB(null);
      }
      return next;
    });
  };

  const duration = compatMode ? externalDuration || 0 : localDuration || externalDuration || 0;
  const currentTime = compatMode ? compatStart + localTime : localTime;
  const pipSupported =
    typeof document !== 'undefined' && Boolean((document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled);

  const isRecentTouch = useCallback(() => Date.now() - lastTouchTimeRef.current < 800, []);

  // Mantém refs sincronizadas para callbacks de timer/toque sem closures obsoletas
  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);
  useEffect(() => {
    draggingRef.current = dragging;
  }, [dragging]);
  useEffect(() => {
    menuOpenRef.current = openMenu !== null;
  }, [openMenu]);

  useEffect(() => {
    try {
      localStorage.setItem(ENHANCE_KEY, enhance);
    } catch {
      // ignore
    }
  }, [enhance]);

  useEffect(() => {
    try {
      localStorage.setItem(SUB_SIZE_KEY, subSize);
    } catch {
      // ignore
    }
  }, [subSize]);

  // Auto-seleciona a melhor legenda padrão ao carregar a lista pela primeira vez para este vídeo
  useEffect(() => {
    if (subtitles.length === 0) return;
    if (autoSelectedSubForRef.current === (title || src)) {
      // Mantém seleção atual se ainda existir
      if (activeSubId && !subtitles.some((s) => s.id === activeSubId)) {
        const def = subtitles.find((s) => s.default) || subtitles[0];
        setActiveSubId(def.id);
      }
      return;
    }
    autoSelectedSubForRef.current = title || src;
    const def = subtitles.find((s) => s.default);
    setActiveSubId(def ? def.id : null);
  }, [subtitles, title, src, activeSubId]);

  const activeSubTrack = activeSubId ? subtitles.find((s) => s.id === activeSubId) || null : null;
  const activeSubVttUrl =
    activeSubTrack && getSubtitleVttUrl ? getSubtitleVttUrl(activeSubTrack, subOffsetMs) : null;

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !activeSubVttUrl) return;
    const forceShow = () => {
      try {
        for (let i = 0; i < v.textTracks.length; i++) {
          v.textTracks[i].mode = 'showing';
        }
      } catch {
        // ignore
      }
    };
    forceShow();
    const t = setTimeout(forceShow, 250);
    return () => clearTimeout(t);
  }, [activeSubVttUrl]);
  useEffect(() => {
    bufferingRef.current = buffering;
  }, [buffering]);
  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  const flashZoom = useCallback((label: string) => {
    setZoomFlash(label);
    if (zoomFlashTimerRef.current) clearTimeout(zoomFlashTimerRef.current);
    zoomFlashTimerRef.current = setTimeout(() => setZoomFlash(null), 1200);
  }, []);

  const clampPan = useCallback((px: number, py: number, z: number) => {
    if (z <= 1.02) return { x: 0, y: 0 };
    const rect = containerRef.current?.getBoundingClientRect();
    const maxX = rect ? ((z - 1) / 2) * rect.width : 200;
    const maxY = rect ? ((z - 1) / 2) * rect.height : 150;
    return {
      x: Math.max(-maxX, Math.min(maxX, px)),
      y: Math.max(-maxY, Math.min(maxY, py)),
    };
  }, []);

  const cycleFitZoom = useCallback(() => {
    if (fitMode === 'contain' && zoom <= 1.05) {
      setFitMode('cover');
      setZoom(1);
      setPan({ x: 0, y: 0 });
      flashZoom('Preencher');
    } else if (fitMode === 'cover' && zoom < 1.2) {
      setFitMode('cover');
      setZoom(1.35);
      setPan({ x: 0, y: 0 });
      flashZoom('Zoom 1.35×');
    } else if (fitMode === 'cover' && zoom < 1.6) {
      setFitMode('cover');
      setZoom(1.75);
      setPan({ x: 0, y: 0 });
      flashZoom('Zoom 1.75×');
    } else {
      setFitMode('contain');
      setZoom(1);
      setPan({ x: 0, y: 0 });
      flashZoom('Ajustar');
    }
    revealHud(true);
  }, [fitMode, zoom, flashZoom]);

  const resetZoom = useCallback(() => {
    setFitMode('contain');
    setZoom(1);
    setPan({ x: 0, y: 0 });
    flashZoom('Ajustar');
  }, [flashZoom]);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const revealHud = useCallback(
    (autoHide = true) => {
      setHudVisible(true);
      clearHideTimer();
      if (autoHide && playingRef.current && !draggingRef.current && !menuOpenRef.current && !bufferingRef.current) {
        const delay = isTouchDeviceRef.current ? 4500 : 2800;
        hideTimerRef.current = setTimeout(() => {
          if (playingRef.current && !draggingRef.current && !menuOpenRef.current && !bufferingRef.current) {
            setHudVisible(false);
          }
        }, delay);
      }
    },
    [clearHideTimer]
  );

  useEffect(() => {
    if (!playing || dragging || buffering || openMenu !== null) {
      clearHideTimer();
      setHudVisible(true);
      return;
    }
    const delay = isTouchDeviceRef.current ? 4500 : 2800;
    hideTimerRef.current = setTimeout(() => {
      if (playingRef.current && !draggingRef.current && !menuOpenRef.current && !bufferingRef.current) {
        setHudVisible(false);
      }
    }, delay);
    return clearHideTimer;
  }, [playing, dragging, buffering, openMenu, clearHideTimer]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearHideTimer();
      if (skipFlashTimerRef.current) clearTimeout(skipFlashTimerRef.current);
      if (zoomFlashTimerRef.current) clearTimeout(zoomFlashTimerRef.current);
      if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
      const v = videoRef.current;
      if (v) {
        try {
          v.pause();
          v.removeAttribute('src');
          v.load();
        } catch {
          // ignore
        }
      }
    };
  }, [clearHideTimer]);

  // Reset timeline/error states when switching source
  useEffect(() => {
    playAttemptedSrcRef.current = null;
    setLocalTime(0);
    if (!compatMode) setLocalDuration(0);
    setBufferedPct(0);
    setBuffering(true);
    setOpenMenu(null);
    setOnlineResults(null);
    setOnlineErr('');
    setSubOffsetMs(0);
    setAutoplayMutedNotice(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setHudVisible(true);
  }, [src, compatMode]);

  const tryAutoPlay = useCallback(
    (v: HTMLVideoElement) => {
      if (playAttemptedSrcRef.current === src) return;
      playAttemptedSrcRef.current = src;
      v.volume = volume;
      v.muted = muted;
      v.playbackRate = speed;
      const p = v.play();
      if (p && typeof p.catch === 'function') {
        p.catch((err: unknown) => {
          const name = (err as { name?: string } | null)?.name;
          if (name === 'NotAllowedError' && !v.muted) {
            // Navegadores mobile/desktop bloqueiam autoplay com som sem gesto direto
            v.muted = true;
            setMuted(true);
            setAutoplayMutedNotice(true);
            v.play().catch(() => {});
          }
        });
      }
    },
    [src, volume, muted, speed]
  );

  // Reset sprite cache reference when previewUrl changes
  useEffect(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    loadingRef.current = false;
    setLoadingAsset(false);
    setFailedAsset(false);
    setHoverPct(null);
    setDragging(false);
    setAsset(previewUrl ? getCachedPreviewAsset(previewUrl) ?? null : null);
  }, [previewUrl]);

  // Sync volume/muted/speed with <video>
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.volume = volume;
    v.muted = muted;
    try {
      localStorage.setItem(VOL_KEY, String(volume));
      localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
    } catch {
      // ignore
    }
  }, [volume, muted]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
  }, [speed, src]);

  // Fullscreen state listener
  useEffect(() => {
    const onFs = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      const active = doc.fullscreenElement || doc.webkitFullscreenElement;
      setIsFullscreen(Boolean(active && active === containerRef.current));
    };
    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('webkitfullscreenchange', onFs);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      document.removeEventListener('webkitfullscreenchange', onFs);
    };
  }, []);

  const ensurePreviewLoaded = useCallback(() => {
    if (!previewUrl || asset || loadingRef.current || failedAsset) return;
    const cached = getCachedPreviewAsset(previewUrl);
    if (cached) {
      setAsset(cached);
      return;
    }
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    loadingRef.current = true;
    setLoadingAsset(true);
    fetchVideoPreviewAsset(previewUrl, ctrl.signal)
      .then((loaded) => {
        if (ctrl.signal.aborted || !mountedRef.current) return;
        setAsset(loaded);
      })
      .catch(() => {
        if (ctrl.signal.aborted || !mountedRef.current) return;
        setFailedAsset(true);
      })
      .finally(() => {
        if (abortRef.current === ctrl) abortRef.current = null;
        loadingRef.current = false;
        if (mountedRef.current) setLoadingAsset(false);
      });
  }, [previewUrl, asset, failedAsset]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      playAttemptedSrcRef.current = src;
      v.play().catch(() => {});
    } else {
      v.pause();
    }
    revealHud(true);
  }, [revealHud, src]);

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    const currentlyMuted = muted || volume === 0;
    const nextMuted = !currentlyMuted;
    const nextVol = !nextMuted && volume === 0 ? 0.8 : volume;
    if (v) {
      // Aplica de forma síncrona dentro do gesto do usuário (exigido por navegadores mobile)
      v.volume = nextVol;
      v.muted = nextMuted;
    }
    setVolume(nextVol);
    setMuted(nextMuted);
    if (!nextMuted) setAutoplayMutedNotice(false);
    revealHud(true);
  }, [muted, volume, revealHud]);

  const handleVolumeChange = useCallback(
    (val: number) => {
      const clamped = Math.max(0, Math.min(1, val));
      const nextMuted = clamped === 0;
      const v = videoRef.current;
      if (v) {
        v.volume = clamped;
        v.muted = nextMuted;
      }
      setVolume(clamped);
      setMuted(nextMuted);
      if (clamped > 0) setAutoplayMutedNotice(false);
      revealHud(true);
    },
    [revealHud]
  );

  const handleUnmutePill = useCallback(() => {
    const nextVol = volume > 0 ? volume : 0.8;
    const v = videoRef.current;
    if (v) {
      v.volume = nextVol;
      v.muted = false;
    }
    setVolume(nextVol);
    setMuted(false);
    setAutoplayMutedNotice(false);
    revealHud(true);
  }, [volume, revealHud]);

  const seekTo = useCallback(
    (targetSec: number) => {
      const maxD = duration > 0 ? duration : Number.MAX_SAFE_INTEGER;
      const clamped = Math.max(0, Math.min(maxD, targetSec));
      if (compatMode && onCompatSeek) {
        onCompatSeek(Math.floor(clamped));
        setLocalTime(0);
      } else if (videoRef.current) {
        videoRef.current.currentTime = clamped;
        setLocalTime(clamped);
      }
      onTimeChange?.(clamped);
      revealHud(true);
    },
    [compatMode, duration, onCompatSeek, onTimeChange, revealHud]
  );

  const flashSkip = useCallback((delta: number) => {
    setSkipFlash({
      label: `${delta > 0 ? '+' : ''}${delta}s`,
      side: delta < 0 ? 'left' : 'right',
    });
    if (skipFlashTimerRef.current) clearTimeout(skipFlashTimerRef.current);
    skipFlashTimerRef.current = setTimeout(() => setSkipFlash(null), 650);
  }, []);

  const skipBy = useCallback(
    (delta: number) => {
      seekTo(currentTime + delta);
      flashSkip(delta);
    },
    [currentTime, seekTo, flashSkip]
  );

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current as (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> }) | null;
    const vid = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void>;
    };
    const active = doc.fullscreenElement || doc.webkitFullscreenElement;
    if (active) {
      if (doc.exitFullscreen) doc.exitFullscreen().catch(() => {});
      else if (doc.webkitExitFullscreen) doc.webkitExitFullscreen().catch?.(() => {});
      return;
    }
    if (el?.requestFullscreen) {
      el.requestFullscreen().catch(() => {
        vid?.webkitEnterFullscreen?.();
      });
    } else if (el?.webkitRequestFullscreen) {
      el.webkitRequestFullscreen().catch?.(() => {
        vid?.webkitEnterFullscreen?.();
      });
    } else {
      vid?.webkitEnterFullscreen?.();
    }
  }, []);

  const togglePiP = useCallback(async () => {
    const v = videoRef.current as (HTMLVideoElement & { requestPictureInPicture?: () => Promise<void> }) | null;
    const doc = document as Document & {
      pictureInPictureElement?: Element | null;
      exitPictureInPicture?: () => Promise<void>;
    };
    if (!v) return;
    try {
      if (doc.pictureInPictureElement) {
        await doc.exitPictureInPicture?.();
      } else {
        await v.requestPictureInPicture?.();
      }
    } catch {
      // ignore
    }
  }, []);

  // Atalhos de teclado dedicados ao player
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const k = e.key.toLowerCase();
      if (e.key === ' ' || k === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (k === 'm') {
        e.preventDefault();
        toggleMute();
      } else if (k === 'f') {
        e.preventDefault();
        toggleFullscreen();
      } else if (k === 'z') {
        e.preventDefault();
        cycleFitZoom();
      } else if (k === 'j' || (e.key === 'ArrowLeft' && !e.shiftKey)) {
        e.preventDefault();
        skipBy(-10);
      } else if (k === 'l' || (e.key === 'ArrowRight' && !e.shiftKey)) {
        e.preventDefault();
        skipBy(10);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        handleVolumeChange(Math.round((volume + 0.1) * 10) / 10);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        handleVolumeChange(Math.round((volume - 0.1) * 10) / 10);
      } else if (duration > 0 && k >= '0' && k <= '9') {
        e.preventDefault();
        seekTo((Number(k) / 10) * duration);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, toggleMute, handleVolumeChange, volume, toggleFullscreen, cycleFitZoom, skipBy, seekTo, duration]);

  const handleVideoClick = (e: ReactMouseEvent<HTMLVideoElement>) => {
    // Ignora cliques sintéticos gerados após toque em navegadores mobile
    if (isRecentTouch() || (e.nativeEvent as PointerEvent).pointerType === 'touch') return;
    togglePlay();
  };

  const handleVideoDoubleClick = () => {
    if (isRecentTouch()) return;
    toggleFullscreen();
  };

  const handleVideoTouchStart = (e: ReactTouchEvent<HTMLVideoElement>) => {
    isTouchDeviceRef.current = true;
    lastTouchTimeRef.current = Date.now();
    if (e.touches.length === 2) {
      if (tapTimerRef.current) {
        clearTimeout(tapTimerRef.current);
        tapTimerRef.current = null;
      }
      lastTapRef.current = null;
      wasPinchingRef.current = true;
      panDragRef.current = null;
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
      pinchRef.current = { startDist: Math.max(10, dist), startZoom: zoomRef.current };
      return;
    }
    const touch = e.touches[0];
    touchStartPosRef.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
    if (touch && zoomRef.current > 1.02) {
      panDragRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        origX: pan.x,
        origY: pan.y,
        moved: false,
      };
    } else {
      panDragRef.current = null;
    }
  };

  const handleVideoTouchMove = (e: ReactTouchEvent<HTMLVideoElement>) => {
    lastTouchTimeRef.current = Date.now();
    if (e.touches.length === 2 && pinchRef.current) {
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
      const raw = pinchRef.current.startZoom * (dist / pinchRef.current.startDist);
      const nextZoom = Number.isFinite(raw) ? Math.max(1, raw) : 1;
      if (nextZoom < 1.04) {
        setZoom(1);
        setPan({ x: 0, y: 0 });
        flashZoom('1.0×');
      } else {
        setZoom(nextZoom);
        setPan((prev) => clampPan(prev.x, prev.y, nextZoom));
        flashZoom(`${nextZoom.toFixed(2)}×`);
      }
      return;
    }
    if (e.touches.length === 1 && panDragRef.current && zoomRef.current > 1.02) {
      const touch = e.touches[0];
      const dx = touch.clientX - panDragRef.current.startX;
      const dy = touch.clientY - panDragRef.current.startY;
      if (Math.hypot(dx, dy) > 4) {
        panDragRef.current.moved = true;
        setPan(clampPan(panDragRef.current.origX + dx, panDragRef.current.origY + dy, zoomRef.current));
      }
    }
  };

  const handleVideoTouchEnd = (e: ReactTouchEvent<HTMLVideoElement>) => {
    e.stopPropagation();
    lastTouchTimeRef.current = Date.now();
    if (wasPinchingRef.current) {
      if (e.touches.length === 0) {
        pinchRef.current = null;
        wasPinchingRef.current = false;
      }
      touchStartPosRef.current = null;
      return;
    }
    if (panDragRef.current?.moved) {
      panDragRef.current = null;
      touchStartPosRef.current = null;
      return;
    }
    panDragRef.current = null;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest('[data-hud="true"], button, input')) {
      touchStartPosRef.current = null;
      return;
    }
    const touch = e.changedTouches[0];
    if (!touch) return;

    const start = touchStartPosRef.current;
    touchStartPosRef.current = null;
    if (start) {
      const dx = Math.abs(touch.clientX - start.x);
      const dy = Math.abs(touch.clientY - start.y);
      if (dx > 16 || dy > 16) return; // Ignora arraste/scroll
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const relX = rect.width > 0 ? (touch.clientX - rect.left) / rect.width : 0.5;
    const side: 'left' | 'center' | 'right' = relX < 0.35 ? 'left' : relX > 0.65 ? 'right' : 'center';
    const now = Date.now();
    const prev = lastTapRef.current;

    if (prev && now - prev.time < 280 && prev.side === side) {
      if (tapTimerRef.current) {
        clearTimeout(tapTimerRef.current);
        tapTimerRef.current = null;
      }
      lastTapRef.current = null;
      if (side === 'left') skipBy(-10);
      else if (side === 'right') skipBy(10);
      else toggleFullscreen();
      return;
    }

    lastTapRef.current = { time: now, side };
    if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
    tapTimerRef.current = setTimeout(() => {
      tapTimerRef.current = null;
      lastTapRef.current = null;
      setHudVisible((vis) => {
        const next = !vis;
        clearHideTimer();
        if (next) {
          if (playingRef.current && !draggingRef.current && !menuOpenRef.current && !bufferingRef.current) {
            hideTimerRef.current = setTimeout(() => {
              if (playingRef.current && !draggingRef.current && !menuOpenRef.current && !bufferingRef.current) {
                setHudVisible(false);
              }
            }, 4500);
          }
        } else {
          setOpenMenu(null);
        }
        return next;
      });
    }, 260);
  };

  // Timeline handlers
  const pctFromClientX = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const handleTrackPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    ensurePreviewLoaded();
    setHoverPct(pctFromClientX(e.clientX));
    revealHud(true);
  };

  const handleTrackPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    ensurePreviewLoaded();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    setDragging(true);
    setHoverPct(pctFromClientX(e.clientX));
    revealHud(false);
  };

  const handleTrackPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (!dragging) return;
    const pct = pctFromClientX(e.clientX);
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (duration > 0) {
      seekTo(pct * duration);
    }
    if (e.pointerType !== 'mouse') {
      setHoverPct(null);
    }
  };

  const handleTrackPointerLeave = () => {
    if (!dragging) setHoverPct(null);
  };

  const safeDur = duration > 0 ? duration : 0.1;
  const displayPct =
    hoverPct !== null && dragging
      ? hoverPct
      : duration > 0
      ? Math.max(0, Math.min(1, currentTime / safeDur))
      : 0;
  const hoverSec = hoverPct !== null && duration > 0 ? hoverPct * duration : 0;

  let frameIdx = 0;
  if (asset && asset.frames > 1 && hoverPct !== null) {
    const norm = Math.max(0, Math.min(1, (hoverPct - 0.04) / 0.92));
    frameIdx = Math.round(norm * (asset.frames - 1));
  }

  const tipW = isFullscreen ? 208 : 160;
  const tipH = isFullscreen ? 156 : 120;
  const halfClamp = Math.round(tipW / 2) + 8;
  const tooltipLeft =
    hoverPct !== null
      ? `clamp(${halfClamp}px, ${(hoverPct * 100).toFixed(2)}%, calc(100% - ${halfClamp}px))`
      : '50%';

  return (
    <div
      ref={containerRef}
      data-deck-player="true"
      onMouseMove={() => {
        if (isRecentTouch()) return;
        revealHud(true);
      }}
      onMouseLeave={() => {
        if (isRecentTouch()) return;
        if (playingRef.current && !draggingRef.current && !menuOpenRef.current) {
          setHudVisible(false);
        }
      }}
      onTouchStart={(e) => {
        isTouchDeviceRef.current = true;
        lastTouchTimeRef.current = Date.now();
        e.stopPropagation();
      }}
      onTouchEnd={(e) => {
        lastTouchTimeRef.current = Date.now();
        e.stopPropagation();
      }}
      className={`relative w-full overflow-hidden bg-black select-none ${
        isFullscreen ? 'h-full w-full flex items-center justify-center rounded-none' : 'max-w-4xl rounded-xl border border-white/[0.08]'
      } ${!hudVisible && playing ? 'cursor-none' : ''}`}
    >
      {/* Filtros SVG de nitidez (executados via GPU no navegador — 0% CPU no servidor) */}
      <svg width="0" height="0" className="absolute pointer-events-none" aria-hidden="true">
        <defs>
          <filter id="deck-sharp-soft">
            <feConvolveMatrix
              order="3"
              preserveAlpha="true"
              kernelMatrix="0 -0.35 0 -0.35 2.4 -0.35 0 -0.35 0"
            />
          </filter>
          <filter id="deck-sharp-strong">
            <feConvolveMatrix
              order="3"
              preserveAlpha="true"
              kernelMatrix="0 -0.6 0 -0.6 3.4 -0.6 0 -0.6 0"
            />
          </filter>
        </defs>
      </svg>

      <video
        ref={videoRef}
        src={src}
        playsInline
        preload="metadata"
        onClick={handleVideoClick}
        onDoubleClick={handleVideoDoubleClick}
        onTouchStart={handleVideoTouchStart}
        onTouchMove={handleVideoTouchMove}
        onTouchEnd={handleVideoTouchEnd}
        style={{
          transform:
            !vrMode && zoom > 1.005
              ? `translate3d(${pan.x.toFixed(1)}px, ${pan.y.toFixed(1)}px, 0) scale(${zoom.toFixed(3)})`
              : undefined,
          transformOrigin: 'center center',
          willChange: !vrMode && zoom > 1.005 ? 'transform' : undefined,
          filter: vrMode ? undefined : ENHANCE_PRESETS.find((p) => p.id === enhance)?.filter,
        }}
        className={`w-full bg-black outline-none sub-size-${subSize} ${
          fitMode === 'cover' ? 'object-cover' : 'object-contain'
        } ${isFullscreen ? 'h-full' : vrMode ? 'h-[58vh] min-h-[300px]' : 'max-h-[72vh]'} ${
          vrMode ? 'opacity-0 pointer-events-none' : ''
        }`}
        onPlay={() => setPlaying(true)}
        onPause={() => {
          setPlaying(false);
          setHudVisible(true);
          flushProgress(true);
        }}
        onEnded={() => {
          setPlaying(false);
          setHudVisible(true);
          flushProgress(true, true);
        }}
        onWaiting={() => setBuffering(true)}
        onSeeking={() => setBuffering(true)}
        onCanPlay={(e) => {
          setBuffering(false);
          tryAutoPlay(e.currentTarget);
        }}
        onPlaying={() => setBuffering(false)}
        onLoadedMetadata={(e) => {
          setBuffering(false);
          const v = e.currentTarget;
          if (!compatMode && Number.isFinite(v.duration)) {
            setLocalDuration(v.duration);
            latestDurRef.current = v.duration;
          } else if (compatMode && externalDuration > 0) {
            latestDurRef.current = externalDuration;
          }
          if (
            !compatMode &&
            !resumedAppliedRef.current &&
            initialTime &&
            initialTime >= 5 &&
            (!Number.isFinite(v.duration) || initialTime < v.duration * 0.92)
          ) {
            try {
              v.currentTime = initialTime;
              resumedAppliedRef.current = true;
              latestTimeRef.current = initialTime;
              lastSavedTimeRef.current = initialTime;
              setLocalTime(initialTime);
              setResumeBanner(initialTime);
              if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current);
              resumeTimerRef.current = setTimeout(() => setResumeBanner(null), 6000);
            } catch {
              // ignore seek error before ready
            }
          }
          v.volume = volume;
          v.muted = muted;
          v.playbackRate = speed;
          tryAutoPlay(v);
        }}
        onDurationChange={(e) => {
          if (!compatMode && Number.isFinite(e.currentTarget.duration)) {
            setLocalDuration(e.currentTarget.duration);
            latestDurRef.current = e.currentTarget.duration;
          }
        }}
        onProgress={(e) => {
          const v = e.currentTarget;
          if (!compatMode && v.duration > 0 && v.buffered.length > 0) {
            const end = v.buffered.end(v.buffered.length - 1);
            setBufferedPct(Math.max(0, Math.min(100, (end / v.duration) * 100)));
          }
        }}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime || 0;
          setLocalTime(t);
          const absT = compatMode ? compatStart + t : t;
          latestTimeRef.current = absT;
          if (compatMode && externalDuration > 0) {
            latestDurRef.current = externalDuration;
          }
          onTimeChange?.(absT);
          flushProgress(false);
        }}
        onError={() => {
          setBuffering(false);
          onError?.();
        }}
      >
        {activeSubVttUrl && activeSubTrack && (
          <track
            key={activeSubVttUrl}
            kind="subtitles"
            src={activeSubVttUrl}
            srcLang={activeSubTrack.lang || 'pt-BR'}
            label={activeSubTrack.label}
            default
          />
        )}
      </video>

      {/* Aviso discreto de retomada automática */}
      {resumeBanner !== null && !vrMode && (
        <div
          data-hud="true"
          onClick={(e) => e.stopPropagation()}
          className="preserve-dark absolute top-3 left-3 z-30 flex items-center gap-2 rounded-full border border-emerald-400/35 bg-black/75 px-3 py-1.5 text-[11px] text-zinc-100 backdrop-blur-md shadow-lg"
        >
          <span>
            Retomado em <strong className="font-mono text-emerald-300">{formatTime(resumeBanner)}</strong>
          </span>
          <button
            type="button"
            onClick={() => {
              const v = videoRef.current;
              if (v) v.currentTime = 0;
              latestTimeRef.current = 0;
              lastSavedTimeRef.current = 0;
              setLocalTime(0);
              setResumeBanner(null);
              if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current);
              onSaveProgressRef.current?.(0, latestDurRef.current, { ended: false });
            }}
            className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-white/20"
          >
            Recomeçar
          </button>
        </div>
      )}

      {/* Visualizador VR (180° / 360° / Óculos) — carregado sob demanda (lazy) */}
      {vrMode && (
        <Suspense
          fallback={
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black text-xs text-zinc-300">
              <Loader2 className="h-6 w-6 animate-spin text-emerald-400" />
              <span>Carregando modo VR...</span>
            </div>
          }
        >
          <VrVideoCanvas
            videoRef={videoRef}
            projection={vrProjection}
            stereoSplit={vrStereoSplit}
            gyroEnabled={vrGyroEnabled}
            recenterNonce={vrRecenterNonce}
            onGyroStatus={setVrGyroStatus}
            onTap={() => {
              if (!playingRef.current) {
                setHudVisible(true);
              } else if (hudVisible) {
                setHudVisible(false);
              } else {
                revealHud(true);
              }
            }}
          />
        </Suspense>
      )}

      {/* Barra flutuante VR (auto-hide junto com o HUD) */}
      {vrMode && (
        <div
          data-hud="true"
          onClick={(e) => {
            e.stopPropagation();
            revealHud(true);
          }}
          onTouchStart={(e) => {
            lastTouchTimeRef.current = Date.now();
            e.stopPropagation();
            revealHud(true);
          }}
          className={`absolute inset-x-0 top-0 z-30 flex flex-col items-center gap-1.5 px-2.5 pt-2.5 pb-6 bg-gradient-to-b from-black/85 via-black/45 to-transparent transition-opacity duration-200 ${
            hudVisible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
          }`}
        >
          <div className="flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto rounded-2xl border border-white/15 bg-black/75 px-2 py-1.5 backdrop-blur-md shadow-xl text-[11px] whitespace-nowrap">
            {VR_PROJECTIONS.map((proj) => (
              <button
                key={proj.id}
                type="button"
                onClick={() => setVrProjection(proj.id)}
                className={`shrink-0 rounded-lg px-2 py-1 font-mono font-medium transition ${
                  vrProjection === proj.id
                    ? 'bg-emerald-500/25 text-emerald-300 border border-emerald-400/40'
                    : 'text-zinc-300 border border-transparent hover:bg-white/10'
                }`}
              >
                {proj.label}
              </button>
            ))}
            <span className="mx-0.5 h-4 w-px bg-white/15" />
            <button
              type="button"
              onClick={handleToggleVrGyro}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium transition ${
                vrGyroEnabled
                  ? 'bg-sky-500/25 text-sky-200 border border-sky-400/40'
                  : 'text-zinc-300 border border-transparent hover:bg-white/10'
              }`}
              title="Alternar controle por giroscópio"
            >
              <Compass className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Giro</span>
            </button>
            <button
              type="button"
              onClick={() => setVrStereoSplit((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium transition ${
                vrStereoSplit
                  ? 'bg-violet-500/25 text-violet-200 border border-violet-400/40'
                  : 'text-zinc-300 border border-transparent hover:bg-white/10'
              }`}
              title="Modo Óculos VR (lado a lado)"
            >
              <Glasses className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Óculos</span>
            </button>
            <button
              type="button"
              onClick={() => setVrRecenterNonce((n) => n + 1)}
              className="rounded-lg p-1 text-zinc-300 hover:bg-white/10"
              title="Recentralizar visão"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setVrMode(false);
                setVrStereoSplit(false);
                setVrGyroEnabled(false);
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-red-500/20 border border-red-400/30 px-2 py-1 font-medium text-red-200 hover:bg-red-500/30"
              title="Sair do modo VR"
            >
              <X className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sair VR</span>
            </button>
          </div>
          {vrGyroStatus.message && (
            <div className="rounded-full border border-amber-400/30 bg-black/80 px-2.5 py-0.5 text-[10px] text-amber-200 backdrop-blur-sm">
              {vrGyroStatus.message}
            </div>
          )}
        </div>
      )}

      {/* Barra superior (título em tela cheia / modo compatível) */}
      {!vrMode && (title || compatMode) && (
        <div
          data-hud="true"
          className={`pointer-events-none absolute inset-x-0 top-0 bg-gradient-to-b from-black/80 via-black/35 to-transparent px-4 pt-3 pb-8 transition-opacity duration-200 ${
            hudVisible ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {isFullscreen && title && (
              <span className="truncate text-sm font-medium text-white drop-shadow">{title}</span>
            )}
            {compatMode && (
              <span className="shrink-0 rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-medium text-emerald-200">
                Compatível
              </span>
            )}
          </div>
        </div>
      )}

      {/* Aviso rápido de ajuste / zoom */}
      {zoomFlash && (
        <div className="pointer-events-none absolute left-1/2 top-12 z-20 -translate-x-1/2 rounded-full border border-white/20 bg-black/75 px-3 py-1 font-mono text-xs font-medium text-white backdrop-blur-sm shadow-lg">
          {zoomFlash}
        </div>
      )}

      {/* Aviso quando autoplay começou mudo por política do navegador */}
      {autoplayMutedNotice && (muted || volume === 0) && (
        <button
          type="button"
          data-hud="true"
          onTouchStart={(e) => {
            lastTouchTimeRef.current = Date.now();
            e.stopPropagation();
          }}
          onTouchEnd={(e) => {
            lastTouchTimeRef.current = Date.now();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            handleUnmutePill();
          }}
          className="absolute left-1/2 top-3 z-20 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-white/25 bg-black/80 px-3.5 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur-md transition hover:bg-emerald-500 hover:text-zinc-950 active:scale-95"
        >
          <VolumeX className="h-3.5 w-3.5" />
          <span>Toque para ativar o som</span>
        </button>
      )}

      {/* Spinner central / Play / Flash ±10s */}
      {buffering && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-black/55 backdrop-blur-sm">
            <Loader2 className="h-6 w-6 animate-spin text-emerald-400" />
          </div>
        </div>
      )}

      {!buffering && (!vrMode || !playing) && (!playing || (isTouchDeviceRef.current && hudVisible)) && (
        <button
          type="button"
          data-hud="true"
          onTouchStart={(e) => {
            lastTouchTimeRef.current = Date.now();
            e.stopPropagation();
          }}
          onTouchEnd={(e) => {
            lastTouchTimeRef.current = Date.now();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            togglePlay();
            revealHud(true);
          }}
          aria-label={playing ? 'Pausar' : 'Reproduzir'}
          className={`absolute inset-0 z-20 m-auto flex h-16 w-16 items-center justify-center rounded-full border border-white/25 text-white backdrop-blur-sm transition hover:scale-105 hover:bg-emerald-500/80 active:scale-95 ${
            playing ? 'bg-black/45' : 'bg-black/60'
          }`}
        >
          {playing ? (
            <Pause className="h-7 w-7 fill-current" />
          ) : (
            <Play className="h-7 w-7 fill-current ml-1" />
          )}
        </button>
      )}

      {skipFlash && (
        <div
          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-full border border-white/20 bg-black/70 px-4 py-2 font-mono text-sm font-semibold text-white backdrop-blur-sm ${
            skipFlash.side === 'left' ? 'left-8' : 'right-8'
          }`}
        >
          {skipFlash.label}
        </div>
      )}

      {/* HUD inferior: timeline com prévia flutuante + controles */}
      <div
        data-hud="true"
        onClick={(e) => {
          e.stopPropagation();
          revealHud(true);
        }}
        onTouchStart={(e) => {
          lastTouchTimeRef.current = Date.now();
          e.stopPropagation();
          revealHud(true);
        }}
        onTouchEnd={(e) => {
          lastTouchTimeRef.current = Date.now();
          e.stopPropagation();
        }}
        className={`absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/95 via-black/65 to-transparent px-3 pt-10 pb-2.5 sm:px-4 sm:pb-3 transition-opacity duration-200 ${
          hudVisible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* Marcador discreto A → B (opcional) */}
        {abEnabled && onUpscaleSegment && duration > 0 && (
          <div className="mb-1.5 flex flex-wrap items-center justify-center gap-1.5 text-[11px]">
            <div className="inline-flex flex-wrap items-center gap-1 rounded-full border border-violet-400/35 bg-black/75 px-2 py-1 backdrop-blur-md shadow-lg">
              <Wand2 className="h-3 w-3 text-violet-300 shrink-0" />
              <button
                type="button"
                onClick={() => {
                  const t = Math.max(0, currentTime);
                  setMarkA(t);
                  if (markB !== null && markB <= t + 0.5) setMarkB(null);
                }}
                className={`rounded-full px-2 py-0.5 font-mono text-[10px] transition ${
                  markA !== null
                    ? 'bg-violet-500/30 text-violet-100'
                    : 'bg-white/10 text-zinc-200 hover:bg-white/20'
                }`}
              >
                {markA !== null ? `A ${formatTime(markA)}` : 'Marcar A'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const t = Math.max(0, currentTime);
                  if (markA !== null && t <= markA + 0.5) {
                    setMarkB(Math.min(duration, markA + 1.0));
                  } else {
                    setMarkB(t);
                  }
                }}
                className={`rounded-full px-2 py-0.5 font-mono text-[10px] transition ${
                  markB !== null
                    ? 'bg-violet-500/30 text-violet-100'
                    : 'bg-white/10 text-zinc-200 hover:bg-white/20'
                }`}
              >
                {markB !== null ? `B ${formatTime(markB)}` : 'Marcar B'}
              </button>
              {markA !== null && markB !== null && markB > markA + 0.5 && (
                <button
                  type="button"
                  onClick={() => {
                    videoRef.current?.pause();
                    if (document.fullscreenElement) {
                      document.exitFullscreen().catch(() => {});
                    }
                    onUpscaleSegment(markA, markB);
                  }}
                  className="rounded-full bg-violet-500 px-2.5 py-0.5 text-[10px] font-semibold text-white hover:bg-violet-400 transition"
                >
                  Upscale A→B ({Math.round(markB - markA)}s)
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setAbEnabled(false);
                  setMarkA(null);
                  setMarkB(null);
                }}
                className="rounded-full p-0.5 text-zinc-400 hover:bg-white/10 hover:text-white"
                title="Fechar marcador A→B"
                aria-label="Fechar marcador A→B"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          </div>
        )}

        {/* Linha do tempo com preview estilo YouTube (funciona igual em tela cheia!) */}
        {duration > 0 && (
          <div
            ref={trackRef}
            role="slider"
            aria-label="Linha do tempo"
            aria-valuemin={0}
            aria-valuemax={Math.floor(duration)}
            aria-valuenow={Math.floor(currentTime)}
            tabIndex={0}
            onPointerMove={handleTrackPointerMove}
            onPointerDown={handleTrackPointerDown}
            onPointerUp={handleTrackPointerUp}
            onPointerCancel={handleTrackPointerUp}
            onPointerLeave={handleTrackPointerLeave}
            className="relative mb-1.5 flex h-6 items-center cursor-pointer touch-none group/bar"
          >
            {hoverPct !== null && (
              <div
                className="pointer-events-none absolute bottom-7 z-30 flex -translate-x-1/2 flex-col items-center gap-1"
                style={{ left: tooltipLeft }}
              >
                {previewUrl && !failedAsset && (
                  <div
                    className="relative overflow-hidden rounded-lg border border-white/30 bg-black shadow-2xl flex items-center justify-center"
                    style={{ width: `${tipW}px`, height: `${tipH}px` }}
                  >
                    {asset ? (
                      !asset.vrCropped &&
                      vrMode &&
                      (vrProjection === '180-sbs' || vrProjection === '360-sbs') ? (
                        <div className="relative h-full w-full overflow-hidden">
                          <div
                            className="absolute inset-y-0 left-0 w-[200%] bg-no-repeat"
                            style={spriteFrameStyle(asset.objectUrl, frameIdx, asset.cols, asset.rows)}
                          />
                        </div>
                      ) : !asset.vrCropped && vrMode && vrProjection === '360-tb' ? (
                        <div className="relative h-full w-full overflow-hidden">
                          <div
                            className="absolute inset-x-0 top-0 h-[200%] bg-no-repeat"
                            style={spriteFrameStyle(asset.objectUrl, frameIdx, asset.cols, asset.rows)}
                          />
                        </div>
                      ) : (
                        <div
                          className="h-full w-full bg-no-repeat"
                          style={spriteFrameStyle(asset.objectUrl, frameIdx, asset.cols, asset.rows)}
                        />
                      )
                    ) : loadingAsset ? (
                      <Loader2 className="h-5 w-5 animate-spin text-emerald-300" />
                    ) : null}
                  </div>
                )}
                <span className="rounded-md border border-white/20 bg-black/90 px-2 py-0.5 font-mono text-[11px] font-medium text-white shadow-lg">
                  {formatTime(hoverSec)}
                </span>
              </div>
            )}

            <div className="relative h-1.5 w-full rounded-full bg-white/25 transition-all group-hover/bar:h-2">
              {!compatMode && bufferedPct > 0 && (
                <div
                  className="absolute inset-y-0 left-0 rounded-full bg-white/35"
                  style={{ width: `${bufferedPct}%` }}
                />
              )}
              {hoverPct !== null && (
                <div
                  className="absolute inset-y-0 left-0 rounded-full bg-white/30"
                  style={{ width: `${hoverPct * 100}%` }}
                />
              )}
              {abEnabled && markA !== null && markB !== null && markB > markA && duration > 0 && (
                <div
                  className="pointer-events-none absolute inset-y-0 rounded-full bg-violet-400/75"
                  style={{
                    left: `${Math.max(0, Math.min(100, (markA / duration) * 100))}%`,
                    width: `${Math.max(1.5, Math.min(100, ((markB - markA) / duration) * 100))}%`,
                  }}
                />
              )}
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-emerald-400"
                style={{ width: `${displayPct * 100}%` }}
              />
              <div
                className={`absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-emerald-300 shadow-md ring-2 ring-black/60 transition-transform ${
                  dragging ? 'scale-125' : 'scale-90 group-hover/bar:scale-110'
                }`}
                style={{ left: `${displayPct * 100}%` }}
              />
            </div>
          </div>
        )}

        {/* Botões de controle */}
        <div className="relative flex items-center justify-between gap-1 sm:gap-2 text-white">
          <div className="flex items-center gap-0.5 sm:gap-2 min-w-0">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={playing ? 'Pausar' : 'Reproduzir'}
              className="rounded-lg p-1 sm:p-1.5 hover:bg-white/15 active:scale-95"
            >
              {playing ? <Pause className="h-4 w-4 sm:h-5 sm:w-5 fill-current" /> : <Play className="h-4 w-4 sm:h-5 sm:w-5 fill-current" />}
            </button>
            <button
              type="button"
              onClick={() => skipBy(-10)}
              aria-label="Voltar 10 segundos"
              title="Voltar 10s (J / ←)"
              className="hidden sm:inline-flex rounded-lg p-1.5 hover:bg-white/15 active:scale-95"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => skipBy(10)}
              aria-label="Avançar 10 segundos"
              title="Avançar 10s (L / →)"
              className="hidden sm:inline-flex rounded-lg p-1.5 hover:bg-white/15 active:scale-95"
            >
              <RotateCw className="h-4 w-4" />
            </button>

            <div className="flex items-center gap-0.5 sm:gap-1">
              <button
                type="button"
                onClick={toggleMute}
                aria-label={muted || volume === 0 ? 'Ativar som' : 'Silenciar'}
                title="Silenciar (M)"
                className="rounded-lg p-1 sm:p-1.5 hover:bg-white/15 active:scale-95"
              >
                {muted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => handleVolumeChange(Number(e.target.value))}
                aria-label="Volume"
                className="hidden sm:block w-16 md:w-20 accent-emerald-400 cursor-pointer touch-none"
              />
            </div>

            <span className="ml-0.5 sm:ml-1 truncate font-mono text-[10px] sm:text-xs text-zinc-200">
              {formatTime(dragging && hoverPct !== null ? hoverSec : currentTime)}
              {duration > 0 ? ` / ${formatTime(duration)}` : ''}
            </span>
          </div>

          <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
            {/* Realce de Imagem / Nitidez HD+ */}
            <div className="sm:relative">
              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === 'enhance' ? null : 'enhance'))}
                title="Realce de imagem / Nitidez HD+"
                aria-label="Realce de imagem"
                className={`rounded-lg p-1 sm:p-1.5 hover:bg-white/15 active:scale-95 ${
                  enhance !== 'off' ? 'text-emerald-300' : 'text-white'
                }`}
              >
                <Sparkles className="h-4 w-4" />
              </button>
              {openMenu === 'enhance' && (
                <div className="absolute bottom-11 left-1 right-1 sm:left-auto sm:right-0 sm:w-56 z-30 max-h-[58vh] overflow-y-auto rounded-xl border border-white/15 bg-[#0C0F16]/95 p-1.5 shadow-2xl backdrop-blur-md space-y-0.5">
                  <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-zinc-400">
                    Realce HD+ (GPU)
                  </div>
                  {ENHANCE_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setEnhance(p.id);
                        setOpenMenu(null);
                        flashZoom(p.label);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                        enhance === p.id
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'text-zinc-200 hover:bg-white/10'
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block text-xs font-medium">{p.label}</span>
                        <span className="block text-[10px] text-zinc-400">{p.desc}</span>
                      </span>
                      {enhance === p.id && <Check className="h-3.5 w-3.5 shrink-0" />}
                    </button>
                  ))}
                  <div className="mt-1 pt-1 border-t border-white/10 space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setVrMode((v) => {
                          const next = !v;
                          if (!next) {
                            setVrStereoSplit(false);
                            setVrGyroEnabled(false);
                          }
                          return next;
                        });
                        setOpenMenu(null);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/10 transition"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <Glasses className="h-3.5 w-3.5 text-sky-300" />
                        <span>Modo VR (180° / 360°)</span>
                      </span>
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[9px] font-semibold ${
                          vrMode
                            ? 'bg-emerald-500/30 text-emerald-200'
                            : 'bg-white/10 text-zinc-400'
                        }`}
                      >
                        {vrMode ? 'ON' : 'OFF'}
                      </span>
                    </button>
                    {onUpscaleSegment && (
                      <button
                        type="button"
                        onClick={() => {
                          toggleAbTool();
                          setOpenMenu(null);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/10 transition"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Wand2 className="h-3.5 w-3.5 text-violet-300" />
                          <span>Marcador A→B</span>
                        </span>
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[9px] font-semibold ${
                            abEnabled
                              ? 'bg-violet-500/30 text-violet-200'
                              : 'bg-white/10 text-zinc-400'
                          }`}
                        >
                          {abEnabled ? 'ON' : 'OFF'}
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Legendas (CC) + Sincronização + Busca Online */}
            {(subtitles.length > 0 || onSearchOnlineSubtitles) && (
              <div className="sm:relative">
                <button
                  type="button"
                  onClick={() => setOpenMenu((m) => (m === 'subtitles' ? null : 'subtitles'))}
                  title="Legendas (CC)"
                  aria-label="Legendas"
                  className={`rounded-lg p-1 sm:p-1.5 hover:bg-white/15 active:scale-95 ${
                    activeSubTrack ? 'text-emerald-300' : 'text-white'
                  }`}
                >
                  <Subtitles className="h-4 w-4" />
                </button>
                {openMenu === 'subtitles' && (
                  <div className="absolute bottom-11 left-1 right-1 sm:left-auto sm:right-0 sm:w-72 z-30 max-h-[58vh] overflow-y-auto rounded-xl border border-white/15 bg-[#0C0F16]/95 p-2 shadow-2xl backdrop-blur-md space-y-2.5">
                    <div className="flex items-center justify-between px-1">
                      <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-400">
                        Legendas
                      </span>
                      <div className="flex items-center gap-0.5 rounded-lg bg-white/[0.06] p-0.5">
                        {(['sm', 'md', 'lg'] as SubSize[]).map((sz) => (
                          <button
                            key={sz}
                            type="button"
                            onClick={() => setSubSize(sz)}
                            className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                              subSize === sz
                                ? 'bg-emerald-500/25 text-emerald-300'
                                : 'text-zinc-400 hover:text-white'
                            }`}
                          >
                            {sz === 'sm' ? 'P' : sz === 'md' ? 'M' : 'G'}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-0.5">
                      <button
                        type="button"
                        onClick={() => setActiveSubId(null)}
                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs ${
                          !activeSubTrack
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'text-zinc-200 hover:bg-white/10'
                        }`}
                      >
                        <span>Desativada</span>
                        {!activeSubTrack && <Check className="h-3.5 w-3.5" />}
                      </button>
                      {subtitles.map((tr) => (
                        <button
                          key={tr.id}
                          type="button"
                          onClick={() => setActiveSubId(tr.id)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs ${
                            activeSubId === tr.id
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'text-zinc-200 hover:bg-white/10'
                          }`}
                        >
                          <span className="truncate">{tr.label}</span>
                          {activeSubId === tr.id && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      ))}
                    </div>

                    {/* Ajuste fino de sincronização */}
                    {activeSubTrack && (
                      <div className="border-t border-white/10 pt-2 space-y-1.5">
                        <div className="flex items-center justify-between px-1 text-[10px] text-zinc-400">
                          <span>Sincronização</span>
                          <span className="font-mono text-zinc-200">
                            {subOffsetMs === 0
                              ? '0.00s'
                              : `${subOffsetMs > 0 ? '+' : ''}${(subOffsetMs / 1000).toFixed(2)}s`}
                          </span>
                        </div>
                        <div className="grid grid-cols-5 gap-1">
                          {[-500, -250, 0, 250, 500].map((delta) => (
                            <button
                              key={delta}
                              type="button"
                              onClick={() =>
                                setSubOffsetMs((cur) => (delta === 0 ? 0 : cur + delta))
                              }
                              className="rounded-md border border-white/10 bg-white/[0.05] py-1 font-mono text-[10px] text-zinc-200 hover:bg-white/15"
                            >
                              {delta === 0 ? '0' : `${delta > 0 ? '+' : ''}${delta / 1000}s`}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Busca online (OpenSubtitles) */}
                    {onSearchOnlineSubtitles && (
                      <div className="border-t border-white/10 pt-2 space-y-2">
                        <div className="flex items-center gap-1.5">
                          <select
                            value={onlineLang}
                            onChange={(e) => setOnlineLang(e.target.value as 'pob' | 'eng')}
                            className="rounded-lg border border-white/15 bg-black/60 px-2 py-1 text-[11px] text-zinc-200"
                          >
                            <option value="pob">PT-BR</option>
                            <option value="eng">EN</option>
                          </select>
                          <button
                            type="button"
                            disabled={onlineSearching}
                            onClick={async () => {
                              setOnlineSearching(true);
                              setOnlineErr('');
                              try {
                                const list = await onSearchOnlineSubtitles(onlineLang);
                                setOnlineResults(list);
                              } catch (err) {
                                setOnlineErr(
                                  err instanceof Error ? err.message : 'Erro ao buscar legendas.'
                                );
                              } finally {
                                setOnlineSearching(false);
                              }
                            }}
                            className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                          >
                            {onlineSearching ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Search className="h-3 w-3" />
                            )}
                            <span>Buscar online</span>
                          </button>
                        </div>

                        {onlineErr && (
                          <div className="text-[10px] text-red-300 px-1">{onlineErr}</div>
                        )}

                        {onlineResults && (
                          <div className="max-h-36 overflow-y-auto space-y-1">
                            {onlineResults.length === 0 ? (
                              <div className="px-1 py-2 text-center text-[10px] text-zinc-400">
                                Nenhuma legenda encontrada para este idioma.
                              </div>
                            ) : (
                              onlineResults.map((cand) => (
                                <button
                                  key={cand.id}
                                  type="button"
                                  disabled={!onDownloadOnlineSubtitle || onlineDownloadingId === cand.id}
                                  onClick={async () => {
                                    if (!onDownloadOnlineSubtitle) return;
                                    setOnlineDownloadingId(cand.id);
                                    setOnlineErr('');
                                    try {
                                      await onDownloadOnlineSubtitle(cand);
                                      setOnlineResults(null);
                                      autoSelectedSubForRef.current = null;
                                    } catch (err) {
                                      setOnlineErr(
                                        err instanceof Error ? err.message : 'Falha ao baixar legenda.'
                                      );
                                    } finally {
                                      setOnlineDownloadingId(null);
                                    }
                                  }}
                                  className="flex w-full items-start justify-between gap-2 rounded-lg border border-white/10 bg-white/[0.04] p-1.5 text-left hover:bg-white/10 disabled:opacity-50"
                                >
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[11px] text-zinc-100">
                                      {cand.release || cand.filename}
                                    </span>
                                    <span className="flex items-center gap-1.5 text-[9px] text-zinc-400">
                                      <span
                                        className={
                                          cand.sync_quality === 'exact'
                                            ? 'text-emerald-300 font-medium'
                                            : cand.sync_quality === 'high'
                                            ? 'text-sky-300 font-medium'
                                            : 'text-zinc-400'
                                        }
                                      >
                                        {cand.sync_quality === 'exact'
                                          ? 'Hash exato'
                                          : cand.sync_quality === 'high'
                                          ? 'Release alta'
                                          : 'Padrão'}
                                      </span>
                                      <span>· {cand.downloads} dls</span>
                                    </span>
                                  </span>
                                  {onlineDownloadingId === cand.id && (
                                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-300 mt-0.5" />
                                  )}
                                </button>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Ajuste / Zoom (Popover estilo Velocidade) */}
            <div className="sm:relative">
              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === 'zoom' ? null : 'zoom'))}
                aria-label="Ajuste de tela e zoom"
                title="Ajustar / Preencher tela / Zoom (Z)"
                className={`inline-flex items-center gap-1 rounded-lg px-1.5 sm:px-2 py-1 text-[11px] font-medium hover:bg-white/15 active:scale-95 ${
                  fitMode === 'cover' || zoom > 1.05 ? 'text-emerald-300' : 'text-white'
                }`}
              >
                <ZoomIn className="h-3.5 w-3.5" />
                <span className="hidden sm:inline font-mono text-[10px]">
                  {zoom > 1.05 ? `${zoom.toFixed(2)}×` : fitMode === 'cover' ? 'Fill' : 'Fit'}
                </span>
              </button>
              {openMenu === 'zoom' && (
                <div className="absolute bottom-11 right-1 sm:right-0 w-48 max-w-[calc(100%-0.5rem)] z-30 rounded-xl border border-white/15 bg-[#0C0F16]/95 p-1 shadow-2xl backdrop-blur-md">
                  <div className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-zinc-400">
                    Tela & Zoom
                  </div>
                  {ZOOM_PRESETS.map((p) => {
                    const active = fitMode === p.fit && Math.abs(zoom - p.zoom) < 0.04;
                    return (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => {
                          setFitMode(p.fit);
                          setZoom(p.zoom);
                          setPan({ x: 0, y: 0 });
                          setOpenMenu(null);
                          flashZoom(p.label);
                        }}
                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                          active
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'text-zinc-200 hover:bg-white/10'
                        }`}
                      >
                        <span>{p.label}</span>
                        {active && <Check className="h-3 w-3" />}
                      </button>
                    );
                  })}
                  {zoom > 1.05 && (
                    <button
                      type="button"
                      onClick={() => {
                        resetZoom();
                        setOpenMenu(null);
                      }}
                      className="mt-1 w-full rounded-lg border-t border-white/10 px-2.5 py-1.5 text-left font-mono text-[11px] text-amber-300 hover:bg-white/10"
                    >
                      Resetar ({zoom.toFixed(2)}× → 1×)
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Velocidade */}
            <div className="sm:relative">
              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === 'speed' ? null : 'speed'))}
                title="Velocidade de reprodução"
                className="rounded-lg px-1.5 sm:px-2 py-1 font-mono text-[11px] font-medium hover:bg-white/15 active:scale-95"
              >
                {speed}×
              </button>
              {openMenu === 'speed' && (
                <div className="absolute bottom-11 right-1 sm:right-0 w-32 z-30 flex flex-col rounded-xl border border-white/15 bg-[#0C0F16]/95 p-1 shadow-2xl backdrop-blur-md">
                  {SPEEDS.map((sp) => (
                    <button
                      key={sp}
                      type="button"
                      onClick={() => {
                        setSpeed(sp);
                        setOpenMenu(null);
                      }}
                      className={`rounded-lg px-3 py-1 text-left font-mono text-xs transition ${
                        speed === sp
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'text-zinc-200 hover:bg-white/10'
                      }`}
                    >
                      {sp}×
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Botão VR direto: aparece quando vídeo VR é detectado ou modo VR está ativo (fallback no menu ✨) */}
            {(vrMode || Boolean(autoVrProjection)) && (
              <button
                type="button"
                onClick={() => {
                  setVrMode((v) => {
                    const next = !v;
                    if (!next) {
                      setVrStereoSplit(false);
                      setVrGyroEnabled(false);
                    }
                    return next;
                  });
                  setOpenMenu(null);
                }}
                aria-label="Modo VR 180°/360°"
                title="Modo VR (180° / 360° / Óculos)"
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition active:scale-95 ${
                  vrMode
                    ? 'bg-emerald-500/25 text-emerald-300 border border-emerald-400/40'
                    : 'hover:bg-white/15 text-sky-300'
                }`}
              >
                <Glasses className="h-4 w-4" />
                <span className="hidden sm:inline">VR</span>
              </button>
            )}

            {pipSupported && (
              <button
                type="button"
                onClick={togglePiP}
                aria-label="Picture-in-Picture"
                title="Picture-in-Picture"
                className="hidden sm:inline-flex rounded-lg p-1.5 hover:bg-white/15 active:scale-95"
              >
                <PictureInPicture2 className="h-4 w-4" />
              </button>
            )}

            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
              title={isFullscreen ? 'Sair da tela cheia (F)' : 'Tela cheia (F)'}
              className="rounded-lg p-1.5 hover:bg-white/15 active:scale-95"
            >
              {isFullscreen ? <Minimize className="h-4 w-4 sm:h-5 sm:w-5" /> : <Maximize className="h-4 w-4 sm:h-5 sm:w-5" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
