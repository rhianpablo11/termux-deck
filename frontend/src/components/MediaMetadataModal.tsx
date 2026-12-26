import { useEffect, useState } from 'react';
import {
  Camera,
  Film,
  Image as ImageIcon,
  Info,
  Loader2,
  MapPin,
  Music,
  Subtitles,
  X,
} from 'lucide-react';
import { ApiError, api } from '../lib/api';
import { formatBytes, formatVideoDuration } from '../lib/format';
import type { MediaMetadata } from '../lib/types';

interface Props {
  open: boolean;
  source: 'files' | 'vault';
  filePath: string;
  fileName: string;
  onClose: () => void;
  onError?: (err: unknown) => void;
}

function Row({ label, value }: { label: string; value: string | number | null | undefined }) {
  if (value === null || value === undefined || value === '' || value === 0) return null;
  return (
    <div className="flex items-start justify-between gap-3 py-1 text-xs border-b border-white/[0.04] last:border-0">
      <span className="text-zinc-400 shrink-0">{label}</span>
      <span className="font-mono text-zinc-100 text-right break-all">{String(value)}</span>
    </div>
  );
}

export function MediaMetadataModal({
  open,
  source,
  filePath,
  fileName,
  onClose,
  onError,
}: Props) {
  const [data, setData] = useState<MediaMetadata | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!open || !filePath) return;
    let alive = true;
    setData(null);
    setErr('');
    setLoading(true);
    const req =
      source === 'vault'
        ? api.vaultOpenMetadata(filePath)
        : api.getFileMetadata(filePath);
    req
      .then((res) => {
        if (!alive) return;
        setData(res);
      })
      .catch((e) => {
        if (!alive) return;
        if (e instanceof ApiError && e.status === 423) {
          onError?.(e);
          return;
        }
        setErr(e instanceof Error ? e.message : 'Erro ao ler metadados.');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, source, filePath, onError]);

  if (!open) return null;

  const fmtDate = (ts: number) => {
    try {
      return new Date(ts * 1000).toLocaleString('pt-BR');
    } catch {
      return String(ts);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="glass-card w-full max-w-lg max-h-[90dvh] rounded-b-none sm:rounded-2xl flex flex-col overflow-hidden"
      >
        <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 sm:px-5 border-b border-white/[0.08]">
          <div className="flex items-center gap-2 min-w-0">
            <Info className="h-4 w-4 text-sky-400 shrink-0" />
            <h3 className="text-sm font-semibold text-zinc-100 truncate">
              Metadados
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 sm:px-5 space-y-3.5">
          <div className="rounded-xl border border-white/[0.06] bg-black/25 px-3 py-2.5">
            <div className="text-xs font-medium text-zinc-100 break-all">{fileName}</div>
            {data && (
              <div className="mt-1 flex flex-wrap gap-2 font-mono text-[11px] text-zinc-400">
                <span>{formatBytes(data.size)}</span>
                <span>· {data.mime}</span>
                {data.container?.duration ? (
                  <span className="text-sky-300">· {formatVideoDuration(data.container.duration)}</span>
                ) : null}
              </div>
            )}
          </div>

          {loading && (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
              Lendo informações do arquivo...
            </div>
          )}

          {err && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {err}
            </div>
          )}

          {data && (
            <>
              <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
                <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Geral
                </div>
                <Row label="Modificado" value={fmtDate(data.modified)} />
                <Row label="Formato" value={data.container?.format_name || data.image?.format} />
                <Row
                  label="Duração"
                  value={data.container?.duration ? `${formatVideoDuration(data.container.duration)} (${data.container.duration}s)` : null}
                />
                <Row
                  label="Bitrate total"
                  value={data.container?.bitrate_kbps ? `${data.container.bitrate_kbps} kbps` : null}
                />
                {data.container?.tags &&
                  Object.entries(data.container.tags).map(([k, v]) => (
                    <Row key={k} label={k} value={v} />
                  ))}
              </div>

              {data.video_streams.length > 0 && (
                <div className="rounded-xl border border-violet-500/25 bg-violet-500/[0.05] p-3 space-y-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-violet-300">
                    <Film className="h-3.5 w-3.5" /> Vídeo ({data.video_streams.length})
                  </div>
                  {data.video_streams.map((vs, idx) => (
                    <div key={idx} className={idx > 0 ? 'pt-2 border-t border-white/[0.06]' : ''}>
                      <Row label="Resolução" value={vs.width && vs.height ? `${vs.width}×${vs.height}` : null} />
                      <Row label="Codec" value={[vs.codec, vs.profile].filter(Boolean).join(' · ')} />
                      <Row label="Taxa de quadros" value={vs.fps ? `${vs.fps} fps` : null} />
                      <Row label="Bitrate" value={vs.bitrate_kbps ? `${vs.bitrate_kbps} kbps` : null} />
                      <Row label="Pixel format" value={vs.pix_fmt} />
                      <Row label="Espaço de cor" value={vs.color_space} />
                      <Row label="Rotação" value={vs.rotation ? `${vs.rotation}°` : null} />
                    </div>
                  ))}
                </div>
              )}

              {data.audio_streams.length > 0 && (
                <div className="rounded-xl border border-pink-500/25 bg-pink-500/[0.05] p-3 space-y-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-pink-300">
                    <Music className="h-3.5 w-3.5" /> Áudio ({data.audio_streams.length})
                  </div>
                  {data.audio_streams.map((as, idx) => (
                    <div key={idx} className={idx > 0 ? 'pt-2 border-t border-white/[0.06]' : ''}>
                      <Row label="Codec" value={as.codec} />
                      <Row
                        label="Canais"
                        value={as.channel_layout || (as.channels ? `${as.channels} ch` : null)}
                      />
                      <Row label="Sample rate" value={as.sample_rate ? `${as.sample_rate} Hz` : null} />
                      <Row label="Bitrate" value={as.bitrate_kbps ? `${as.bitrate_kbps} kbps` : null} />
                      <Row label="Idioma" value={as.language} />
                      <Row label="Título" value={as.title} />
                    </div>
                  ))}
                </div>
              )}

              {data.subtitle_streams.length > 0 && (
                <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.05] p-3 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                    <Subtitles className="h-3.5 w-3.5" /> Legendas ({data.subtitle_streams.length})
                  </div>
                  {data.subtitle_streams.map((ss, idx) => (
                    <Row
                      key={idx}
                      label={`Faixa ${idx + 1}`}
                      value={[ss.codec, ss.language, ss.title].filter(Boolean).join(' · ')}
                    />
                  ))}
                </div>
              )}

              {data.image && (
                <div className="rounded-xl border border-sky-500/25 bg-sky-500/[0.05] p-3">
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-sky-300">
                    <ImageIcon className="h-3.5 w-3.5" /> Imagem
                  </div>
                  <Row label="Dimensões" value={`${data.image.width}×${data.image.height}`} />
                  <Row label="Megapixels" value={`${data.image.megapixels} MP`} />
                  <Row label="Formato" value={data.image.format} />
                  <Row label="Modo de cor" value={data.image.mode} />
                  <Row label="Transparência" value={data.image.has_alpha ? 'Sim (alpha)' : 'Não'} />
                  <Row label="DPI" value={data.image.dpi ? `${data.image.dpi[0]}×${data.image.dpi[1]}` : null} />
                </div>
              )}

              {data.exif && (
                <div className="rounded-xl border border-amber-500/25 bg-amber-500/[0.05] p-3">
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                    <Camera className="h-3.5 w-3.5" /> EXIF / Câmera
                  </div>
                  <Row label="Marca" value={data.exif.make} />
                  <Row label="Modelo" value={data.exif.model} />
                  <Row label="Lente" value={data.exif.lens} />
                  <Row label="Data da foto" value={data.exif.date_taken} />
                  <Row label="Exposição" value={data.exif.exposure} />
                  <Row label="Abertura" value={data.exif.aperture} />
                  <Row label="ISO" value={data.exif.iso} />
                  <Row label="Distância focal" value={data.exif.focal_length} />
                  <Row label="Software" value={data.exif.software} />
                  {data.exif.gps && (
                    <div className="flex items-start justify-between gap-3 py-1 text-xs">
                      <span className="inline-flex items-center gap-1 text-zinc-400">
                        <MapPin className="h-3 w-3 text-amber-300" /> GPS
                      </span>
                      <span className="font-mono text-zinc-100">
                        {data.exif.gps.lat}, {data.exif.gps.lon}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="shrink-0 border-t border-white/[0.08] px-4 py-3 sm:px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex justify-end">
          <button type="button" onClick={onClose} className="btn-secondary text-xs">
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
