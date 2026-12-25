import { ReactNode, useEffect, useRef, useState } from 'react';
import { Loader2, Play } from 'lucide-react';

interface Props {
  posterUrl: string;
  previewUrl: string;
  alt: string;
  frames?: number;
  fallback: ReactNode;
  sizeLabel?: string;
}

// Fila global com concorrência máxima de 2 para pré-carregar tiras de vídeo sem sobrecarregar o celular
const _loadedUrls = new Set<string>();
const _failedUrls = new Set<string>();
const _pendingCallbacks = new Map<string, Array<(ok: boolean) => void>>();
const _queue: string[] = [];
let _inFlight = 0;
const _MAX_CONCURRENT = 2;

function _pumpQueue() {
  while (_inFlight < _MAX_CONCURRENT && _queue.length > 0) {
    const url = _queue.shift()!;
    if (_loadedUrls.has(url)) {
      _finishUrl(url, true);
      continue;
    }
    if (_failedUrls.has(url)) {
      _finishUrl(url, false);
      continue;
    }
    _inFlight += 1;
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      _loadedUrls.add(url);
      _inFlight -= 1;
      _finishUrl(url, true);
      _pumpQueue();
    };
    img.onerror = () => {
      _failedUrls.add(url);
      _inFlight -= 1;
      _finishUrl(url, false);
      _pumpQueue();
    };
    img.src = url;
  }
}

function _finishUrl(url: string, ok: boolean) {
  const cbs = _pendingCallbacks.get(url);
  if (cbs) {
    _pendingCallbacks.delete(url);
    for (const cb of cbs) cb(ok);
  }
}

function _enqueuePreview(url: string, cb: (ok: boolean) => void, highPriority = false) {
  if (_loadedUrls.has(url)) {
    cb(true);
    return;
  }
  if (_failedUrls.has(url)) {
    cb(false);
    return;
  }
  const existing = _pendingCallbacks.get(url);
  if (existing) {
    existing.push(cb);
    if (highPriority) {
      const idx = _queue.indexOf(url);
      if (idx > 0) {
        _queue.splice(idx, 1);
        _queue.unshift(url);
      }
    }
    return;
  }
  _pendingCallbacks.set(url, [cb]);
  if (highPriority) {
    _queue.unshift(url);
  } else {
    _queue.push(url);
  }
  _pumpQueue();
}

function _isTouchDevice(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(hover: none), (pointer: coarse)').matches;
}

export function VideoHoverThumb({
  posterUrl,
  previewUrl,
  alt,
  frames = 6,
  fallback,
  sizeLabel,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [posterFailed, setPosterFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [stripReady, setStripReady] = useState(() => _loadedUrls.has(previewUrl));
  const [stripFailed, setStripFailed] = useState(() => _failedUrls.has(previewUrl));
  const [loadingStrip, setLoadingStrip] = useState(false);
  const [frame, setFrame] = useState(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const requestStrip = (highPriority: boolean) => {
    if (_loadedUrls.has(previewUrl)) {
      setStripReady(true);
      setLoadingStrip(false);
      return;
    }
    if (_failedUrls.has(previewUrl)) {
      setStripFailed(true);
      setLoadingStrip(false);
      return;
    }
    if (highPriority) setLoadingStrip(true);
    _enqueuePreview(
      previewUrl,
      (ok) => {
        if (!mountedRef.current) return;
        setLoadingStrip(false);
        if (ok) setStripReady(true);
        else setStripFailed(true);
      },
      highPriority
    );
  };

  // Pré-carrega suavemente quando o card se aproxima da viewport (0 ms ao interagir)
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          requestStrip(false);
          io.disconnect();
        }
      },
      { rootMargin: '120px' }
    );
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewUrl]);

  // No mobile/touch, reproduz automaticamente quando o card está bem visível na tela
  useEffect(() => {
    if (!_isTouchDevice()) return;
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((e) => e.isIntersecting && e.intersectionRatio >= 0.65);
        if (visible) {
          requestStrip(true);
          setPlaying(true);
        } else {
          setPlaying(false);
          setFrame(0);
        }
      },
      { threshold: [0, 0.65, 1] }
    );
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewUrl]);

  // Ciclo automático contínuo (450 ms por quadro)
  useEffect(() => {
    if (!playing || !stripReady || frames <= 1) return;
    const t = setInterval(() => {
      setFrame((f) => (f + 1) % frames);
    }, 450);
    return () => clearInterval(t);
  }, [playing, stripReady, frames]);

  const handleEnter = () => {
    if (_isTouchDevice()) return;
    setFrame(0);
    setPlaying(true);
    requestStrip(true);
  };

  const handleLeave = () => {
    if (_isTouchDevice()) return;
    setPlaying(false);
    setFrame(0);
  };

  const showStrip = playing && stripReady && !stripFailed;
  const bgPosX = frames > 1 ? (frame / (frames - 1)) * 100 : 0;

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full overflow-hidden bg-[#0A0C12] flex items-center justify-center"
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
    >
      {showStrip ? (
        <div
          aria-label={alt}
          className="h-full w-full bg-no-repeat"
          style={{
            backgroundImage: `url("${previewUrl}")`,
            backgroundSize: `${frames * 100}% 100%`,
            backgroundPosition: `${bgPosX}% 50%`,
          }}
        />
      ) : !posterFailed ? (
        <img
          src={posterUrl}
          alt={alt}
          loading="lazy"
          decoding="async"
          onError={() => setPosterFailed(true)}
          className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
        />
      ) : (
        <div className="scale-150">{fallback}</div>
      )}

      {!showStrip && (
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/20">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-black/65 text-white border border-white/25 backdrop-blur-sm">
            {playing && loadingStrip ? (
              <Loader2 className="h-4 w-4 animate-spin text-emerald-300" />
            ) : (
              <Play className="h-4 w-4 fill-current ml-0.5" />
            )}
          </span>
        </span>
      )}

      {showStrip && frames > 1 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-black/50">
          <div
            className="h-full bg-emerald-400 transition-all duration-300 ease-linear"
            style={{ width: `${((frame + 1) / frames) * 100}%` }}
          />
        </div>
      )}

      {sizeLabel && (
        <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded-md bg-black/65 px-1.5 py-0.5 font-mono text-[10px] text-zinc-100 backdrop-blur-sm">
          {sizeLabel}
        </span>
      )}
    </div>
  );
}
