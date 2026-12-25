import { MouseEvent, ReactNode, useEffect, useRef, useState } from 'react';
import { Play } from 'lucide-react';

interface Props {
  posterUrl: string;
  previewUrl: string;
  alt: string;
  frames?: number;
  fallback: ReactNode;
  sizeLabel?: string;
}

export function VideoHoverThumb({
  posterUrl,
  previewUrl,
  alt,
  frames = 6,
  fallback,
  sizeLabel,
}: Props) {
  const [posterFailed, setPosterFailed] = useState(false);
  const [hovering, setHovering] = useState(false);
  const [stripReady, setStripReady] = useState(false);
  const [stripFailed, setStripFailed] = useState(false);
  const [frame, setFrame] = useState(0);
  const [scrubbing, setScrubbing] = useState(false);
  const requestedRef = useRef(false);

  const ensureStripLoaded = () => {
    if (requestedRef.current || stripReady || stripFailed) return;
    requestedRef.current = true;
    const img = new Image();
    img.onload = () => setStripReady(true);
    img.onerror = () => setStripFailed(true);
    img.src = previewUrl;
  };

  useEffect(() => {
    if (!hovering || !stripReady || scrubbing || frames <= 1) return;
    const t = setInterval(() => {
      setFrame((f) => (f + 1) % frames);
    }, 750);
    return () => clearInterval(t);
  }, [hovering, stripReady, scrubbing, frames]);

  const handleEnter = () => {
    setHovering(true);
    setScrubbing(false);
    setFrame(0);
    ensureStripLoaded();
  };

  const handleLeave = () => {
    setHovering(false);
    setScrubbing(false);
    setFrame(0);
  };

  const handleMove = (e: MouseEvent<HTMLDivElement>) => {
    if (!stripReady || frames <= 1) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(0.999, (e.clientX - rect.left) / rect.width));
    const idx = Math.floor(ratio * frames);
    setScrubbing(true);
    setFrame(idx);
  };

  const showStrip = hovering && stripReady && !stripFailed;
  const bgPosX = frames > 1 ? (frame / (frames - 1)) * 100 : 0;

  return (
    <div
      className="relative h-full w-full overflow-hidden bg-[#0A0C12] flex items-center justify-center"
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      onMouseMove={handleMove}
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
            <Play className="h-4 w-4 fill-current ml-0.5" />
          </span>
        </span>
      )}

      {showStrip && frames > 1 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-black/50">
          <div
            className="h-full bg-emerald-400 transition-all duration-100"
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
