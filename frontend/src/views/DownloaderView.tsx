import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Disc3,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  Link2,
  ListVideo,
  Loader2,
  Lock,
  Music,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Video,
  XCircle,
} from 'lucide-react';
import { InlineVaultUnlock } from '../components/InlineVaultUnlock';
import { api, ApiError } from '../lib/api';
import { formatDuration } from '../lib/format';
import type {
  DownloaderStatus,
  DownloadJob,
  DownloadProbeResult,
  ImageProbeResult,
  NavTab,
  VaultStatus,
} from '../lib/types';

interface Props {
  onAuthRequired: () => void;
  onNotify: (type: 'ok' | 'err', text: string) => void;
  onOpenFolder: (path: string, highlight?: string) => void;
  onOpenVault?: (target: { mode: 'open' | 'encrypted'; path?: string; highlight?: string }) => void;
  onOpenTab?: (tab: NavTab) => void;
  onVaultUnlocked?: (st: VaultStatus) => void;
}

const QUALITY_OPTIONS: { id: string; label: string; kind: 'video' | 'audio' }[] = [
  { id: 'best', label: 'Melhor MP4', kind: 'video' },
  { id: '1080', label: '1080p', kind: 'video' },
  { id: '720', label: '720p', kind: 'video' },
  { id: '480', label: '480p', kind: 'video' },
  { id: 'mp3', label: 'Áudio MP3', kind: 'audio' },
  { id: 'm4a', label: 'Áudio M4A', kind: 'audio' },
];

const JOB_BADGES: Record<
  DownloadJob['status'],
  { label: string; cls: string }
> = {
  queued: {
    label: 'Na fila',
    cls: 'bg-zinc-500/15 border-white/[0.10] text-zinc-300',
  },
  downloading: {
    label: 'Baixando',
    cls: 'bg-sky-500/15 border-sky-500/30 text-sky-300',
  },
  processing: {
    label: 'Processando',
    cls: 'bg-amber-500/15 border-amber-500/30 text-amber-300',
  },
  done: {
    label: 'Concluído',
    cls: 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300',
  },
  error: {
    label: 'Erro',
    cls: 'bg-red-500/15 border-red-500/30 text-red-300',
  },
  canceled: {
    label: 'Cancelado',
    cls: 'bg-zinc-500/15 border-white/[0.08] text-zinc-400',
  },
};

export function DownloaderView({
  onAuthRequired,
  onNotify,
  onOpenFolder,
  onOpenVault,
  onOpenTab,
  onVaultUnlocked,
}: Props) {
  const [status, setStatus] = useState<DownloaderStatus | null>(null);
  const [jobs, setJobs] = useState<DownloadJob[]>([]);
  const [url, setUrl] = useState('');
  const [quality, setQuality] = useState('best');
  const [destination, setDestination] = useState('');
  const [dirSuggestions, setDirSuggestions] = useState<string[]>([]);
  const [showDirSuggest, setShowDirSuggest] = useState(false);
  const [vaultMode, setVaultMode] = useState<'none' | 'open' | 'encrypted'>('none');
  const [vaultSubpath, setVaultSubpath] = useState('');
  const [vaultAutoEncrypt, setVaultAutoEncrypt] = useState(false);
  const [vaultDirs, setVaultDirs] = useState<string[]>([]);
  const [allowPlaylist, setAllowPlaylist] = useState(false);
  const [subtitles, setSubtitles] = useState(false);
  const [probing, setProbing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [updatingEngine, setUpdatingEngine] = useState(false);
  const [verifyingIntegrity, setVerifyingIntegrity] = useState(false);
  const [redownloadingId, setRedownloadingId] = useState<string | null>(null);
  const [downloaderMode, setDownloaderMode] = useState<'media' | 'images'>('media');
  const [imageProbe, setImageProbe] = useState<ImageProbeResult | null>(null);
  const [imageProbing, setImageProbing] = useState(false);
  const [selectedImages, setSelectedImages] = useState<Set<string>>(new Set());
  const [imageExtFilter, setImageExtFilter] = useState<string>('all');
  const [imageCreateSubfolder, setImageCreateSubfolder] = useState(true);
  const [imageSubfolder, setImageSubfolder] = useState('');
  const [failedPreviewUrls, setFailedPreviewUrls] = useState<Set<string>>(new Set());
  const [probe, setProbe] = useState<DownloadProbeResult | null>(null);
  const [selectedScrapedUrl, setSelectedScrapedUrl] = useState<string | null>(null);
  const [smZipUploading, setSmZipUploading] = useState<number | null>(null);
  const smZipInputRef = useRef<HTMLInputElement | null>(null);

  const handleError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) {
        onAuthRequired();
        return;
      }
      onNotify('err', err instanceof Error ? err.message : 'Erro no Downloader.');
    },
    [onAuthRequired, onNotify]
  );

  const refreshJobs = useCallback(async () => {
    try {
      const list = await api.listDownloadJobs();
      setJobs(list);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onAuthRequired();
    }
  }, [onAuthRequired]);

  useEffect(() => {
    api
      .getDownloaderStatus()
      .then((st) => {
        setStatus(st);
        if (st.destinations.length > 0 && !destination) {
          setDestination(st.destinations[0].path);
        }
        if (st.can_vault && st.vault_unlocked) {
          api
            .vaultOpenDirs()
            .then(setVaultDirs)
            .catch(() => setVaultDirs([]));
        }
      })
      .catch(handleError);
    refreshJobs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (vaultMode !== 'none' || !showDirSuggest) return;
    const t = setTimeout(() => {
      api
        .suggestDirs(destination, 12)
        .then(setDirSuggestions)
        .catch(() => setDirSuggestions([]));
    }, 200);
    return () => clearTimeout(t);
  }, [destination, vaultMode, showDirSuggest]);

  const hasActiveJobs = useMemo(
    () =>
      jobs.some((j) =>
        ['queued', 'downloading', 'processing'].includes(j.status)
      ),
    [jobs]
  );

  useEffect(() => {
    const ms = hasActiveJobs ? 1500 : 6000;
    const t = setInterval(refreshJobs, ms);
    return () => clearInterval(t);
  }, [hasActiveJobs, refreshJobs]);

  const handleProbe = async (e?: FormEvent) => {
    e?.preventDefault();
    const clean = url.trim();
    if (!clean) return;
    setProbing(true);
    setProbe(null);
    setSelectedScrapedUrl(null);
    try {
      const result = await api.probeDownloadUrl(clean, allowPlaylist);
      setProbe(result);
      if (result.engine === 'scraper' && result.media_items.length > 0) {
        setSelectedScrapedUrl(result.media_items[0].url);
      }
      if (result.engine === 'direct') {
        setQuality('direct');
      } else if (result.engine === 'suamusica') {
        setQuality('mp3');
      } else if (quality === 'direct') {
        setQuality('best');
      }
    } catch (err) {
      handleError(err);
    } finally {
      setProbing(false);
    }
  };

  const handleVaultUnlocked = useCallback(
    (st: VaultStatus) => {
      setStatus((prev) =>
        prev
          ? { ...prev, vault_unlocked: st.unlocked, vault_configured: st.configured }
          : prev
      );
      api
        .vaultOpenDirs()
        .then(setVaultDirs)
        .catch(() => setVaultDirs([]));
      refreshJobs();
      onVaultUnlocked?.(st);
      onNotify('ok', 'Cofre destrancado!');
    },
    [refreshJobs, onVaultUnlocked, onNotify]
  );

  const handleProbeImages = async (e?: FormEvent) => {
    e?.preventDefault();
    const clean = url.trim();
    if (!clean) return;
    setImageProbing(true);
    setImageProbe(null);
    setSelectedImages(new Set());
    setFailedPreviewUrls(new Set());
    setImageExtFilter('all');
    try {
      const result = await api.probeSiteImages(clean);
      setImageProbe(result);
      setImageSubfolder(result.suggested_subfolder || '');
      setSelectedImages(new Set(result.images.map((i) => i.url)));
      onNotify('ok', `${result.total} imagem(ns) encontrada(s)!`);
    } catch (err) {
      handleError(err);
    } finally {
      setImageProbing(false);
    }
  };

  const filteredScrapedImages = useMemo(() => {
    if (!imageProbe) return [];
    if (imageExtFilter === 'all') return imageProbe.images;
    return imageProbe.images.filter((i) => i.ext === imageExtFilter);
  }, [imageProbe, imageExtFilter]);

  const handleDownloadSelectedImages = async () => {
    if (!imageProbe || selectedImages.size === 0) return;
    if (vaultMode !== 'none' && !status?.vault_unlocked) {
      onNotify('err', 'Destranque o Cofre antes de baixar diretamente para ele.');
      return;
    }
    const chosenUrls = imageProbe.images
      .filter((i) => selectedImages.has(i.url))
      .map((i) => i.url);
    if (chosenUrls.length === 0) return;
    setSubmitting(true);
    try {
      await api.createImageBatchJob({
        source_url: imageProbe.url,
        images: chosenUrls,
        referer: imageProbe.url,
        subfolder: imageCreateSubfolder ? imageSubfolder.trim() : '',
        title: imageProbe.title,
        destination: vaultMode === 'none' ? destination || undefined : undefined,
        vault_mode: vaultMode,
        vault_subpath: vaultMode === 'open' ? vaultSubpath : '',
        vault_auto_encrypt: vaultMode === 'open' ? vaultAutoEncrypt : false,
      });
      onNotify(
        'ok',
        `${chosenUrls.length} imagem(ns) adicionada(s) à fila${
          imageCreateSubfolder && imageSubfolder.trim() ? ` em "${imageSubfolder.trim()}"` : ''
        }!`
      );
      setImageProbe(null);
      setSelectedImages(new Set());
      setUrl('');
      await refreshJobs();
    } catch (err) {
      handleError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleImportSuaMusicaZip = async (file: File | undefined) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.zip')) {
      onNotify('err', 'Selecione um arquivo .ZIP do álbum.');
      return;
    }
    if (vaultMode !== 'none' && !status?.vault_unlocked) {
      onNotify('err', 'Destranque o Cofre antes de importar para ele.');
      return;
    }
    setSmZipUploading(0);
    try {
      const sm = probe?.suamusica_album;
      await api.importSuaMusicaZip(
        file,
        {
          title: sm?.title || probe?.title || '',
          artist: sm?.artist || probe?.uploader || '',
          album: sm?.title || probe?.title || '',
          genre: sm?.genre || '',
          cover_url: sm?.cover_url || probe?.thumbnail || '',
          destination: vaultMode === 'none' ? destination || undefined : undefined,
          vault_mode: vaultMode,
          vault_subpath: vaultMode === 'open' ? vaultSubpath : '',
          vault_auto_encrypt: vaultMode === 'open' ? vaultAutoEncrypt : false,
        },
        (pct) => setSmZipUploading(pct)
      );
      onNotify('ok', 'Álbum .ZIP enviado! Extraindo faixas e aplicando capa + ID3v2.3 em 2º plano.');
      setProbe(null);
      setUrl('');
      await refreshJobs();
    } catch (err) {
      handleError(err);
    } finally {
      setSmZipUploading(null);
      if (smZipInputRef.current) smZipInputRef.current.value = '';
    }
  };

  const handleStartDownload = async (directUrl?: string, downloadAllScraped = false) => {
    const selectedItem =
      !downloadAllScraped && probe && probe.engine === 'scraper' && selectedScrapedUrl
        ? probe.media_items.find((i) => i.url === selectedScrapedUrl)
        : undefined;
    const sourceUrl = (probe?.url || directUrl || url).trim();
    const targetUrl = (
      downloadAllScraped
        ? probe?.url || url
        : directUrl || selectedItem?.url || probe?.url || url
    ).trim();
    if (!targetUrl) {
      onNotify('err', 'Cole uma URL antes de baixar.');
      return;
    }
    const isHlsOrDash =
      targetUrl.toLowerCase().includes('.m3u8') ||
      targetUrl.toLowerCase().includes('.mpd');
    const chosenEngine = downloadAllScraped
      ? 'scraper_all'
      : selectedItem?.engine ||
        (isHlsOrDash
          ? 'yt-dlp'
          : probe?.engine === 'direct'
          ? 'direct'
          : probe?.engine === 'scraper' && selectedItem
          ? 'direct'
          : 'yt-dlp');
    const chosenQuality =
      chosenEngine === 'direct'
        ? 'direct'
        : quality === 'direct'
        ? 'best'
        : quality;

    if (vaultMode !== 'none' && !status?.vault_unlocked) {
      onNotify('err', 'Destranque o Cofre antes de baixar diretamente para ele.');
      return;
    }

    const isAudioOnly = chosenQuality === 'mp3' || chosenQuality === 'm4a';
    setSubmitting(true);
    try {
      await api.createDownloadJob({
        url: targetUrl,
        source_url: sourceUrl || targetUrl,
        auto_scrape_fallback: !selectedItem,
        quality: chosenQuality,
        resolution: isAudioOnly ? null : probe?.resolution || null,
        destination: vaultMode === 'none' ? destination || undefined : undefined,
        allow_playlist: allowPlaylist,
        subtitles,
        engine: chosenEngine,
        title: probe?.title || null,
        thumbnail: probe?.thumbnail || null,
        extractor: downloadAllScraped ? 'Scraper (Lote)' : probe?.extractor || null,
        referer: selectedItem?.referer || null,
        vault_mode: vaultMode,
        vault_subpath: vaultMode === 'open' ? vaultSubpath : '',
        vault_auto_encrypt: vaultMode === 'open' ? vaultAutoEncrypt : false,
      });
      onNotify(
        'ok',
        downloadAllScraped
          ? `Lote de ${probe?.media_items.length || 0} mídias adicionado à fila em subpasta!`
          : vaultMode === 'none'
          ? 'Download adicionado à fila!'
          : vaultMode === 'open'
          ? vaultAutoEncrypt
            ? 'Download adicionado (Cofre Isolado → auto AES-256 ao concluir)!'
            : 'Download adicionado (destino: Cofre Isolado)!'
          : 'Download adicionado (destino: Cofre AES-256)!'
      );
      setProbe(null);
      setSelectedScrapedUrl(null);
      setUrl('');
      await refreshJobs();
    } catch (err) {
      handleError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRedownload = async (job: DownloadJob) => {
    const link = (job.source_url || job.url || '').trim();
    if (!link) return;
    const isVaultJob = Boolean(job.in_vault);
    if (isVaultJob && !status?.vault_unlocked) {
      onNotify('err', 'Destranque o Cofre para baixar novamente direto nele (ou carregue a URL acima).');
      return;
    }
    setSubmitting(true);
    try {
      await api.createDownloadJob({
        url: link,
        source_url: link,
        auto_scrape_fallback: true,
        quality: job.quality || 'best',
        destination: !isVaultJob ? job.destination || destination || undefined : undefined,
        allow_playlist: Boolean(job.allow_playlist),
        subtitles: Boolean(job.subtitles),
        engine: job.engine === 'scraper_all' ? 'scraper_all' : job.engine === 'direct' ? 'direct' : 'yt-dlp',
        title: job.title || null,
        thumbnail: job.thumbnail || null,
        extractor: job.extractor || null,
        vault_mode: job.in_vault || 'none',
        vault_subpath: job.in_vault === 'open' ? job.vault_subpath || '' : '',
        vault_auto_encrypt: Boolean(job.vault_auto_encrypt),
      });
      onNotify('ok', 'Download reenviado para a fila!');
      await refreshJobs();
    } catch (err) {
      handleError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyUrl = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      onNotify('ok', 'Link copiado!');
    } catch {
      onNotify('err', 'Não foi possível copiar o link.');
    }
  };

  const handleUpdateEngine = async () => {
    setUpdatingEngine(true);
    try {
      const updated = await api.updateYtDlp();
      setStatus(updated);
      onNotify('ok', `yt-dlp atualizado (${updated.yt_dlp_version || 'ok'})!`);
    } catch (err) {
      handleError(err);
    } finally {
      setUpdatingEngine(false);
    }
  };

  const handleCancel = async (id: string) => {
    try {
      await api.cancelDownloadJob(id);
      await refreshJobs();
    } catch (err) {
      handleError(err);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteDownloadJob(id);
      await refreshJobs();
    } catch (err) {
      handleError(err);
    }
  };

  const handleClearHistory = async () => {
    try {
      await api.clearDownloadHistory();
      await refreshJobs();
      onNotify('ok', 'Histórico limpo.');
    } catch (err) {
      handleError(err);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Engines */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-zinc-100">
            Downloader (MeTube · yt-dlp + Scraper)
          </h2>
          <p className="text-xs text-zinc-400">
            YouTube, Instagram, TikTok, X, playlists e links diretos — 0 MB de RAM quando parado.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-[11px] font-mono ${
              status?.yt_dlp_available
                ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                : 'bg-red-500/10 border-red-500/25 text-red-300'
            }`}
          >
            yt-dlp {status?.yt_dlp_version || 'ausente'}
          </span>
          <span
            className={`inline-flex items-center rounded-xl border px-2.5 py-1 text-[11px] font-mono ${
              status?.ffmpeg_available
                ? 'bg-sky-500/10 border-sky-500/25 text-sky-300'
                : 'bg-amber-500/10 border-amber-500/25 text-amber-300'
            }`}
          >
            ffmpeg {status?.ffmpeg_available ? 'ok' : 'ausente'}
          </span>
          <span
            className={`inline-flex items-center rounded-xl border px-2.5 py-1 text-[11px] font-mono ${
              status?.node_available
                ? 'bg-violet-500/10 border-violet-500/25 text-violet-300'
                : 'bg-zinc-500/10 border-white/[0.08] text-zinc-400'
            }`}
          >
            node {status?.node_available ? 'ok' : 'n/a'}
          </span>
          <button
            type="button"
            disabled={updatingEngine}
            onClick={handleUpdateEngine}
            className="btn-secondary py-1.5 px-3 text-xs"
            title="Atualizar yt-dlp para suportar mudanças nos sites"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${updatingEngine ? 'animate-spin' : ''}`} />
            Atualizar
          </button>
        </div>
      </div>

      {/* Formulário principal */}
      <div className="glass-card p-5 space-y-4">
        <div className="inline-flex rounded-xl border border-white/[0.08] bg-white/[0.04] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setDownloaderMode('media')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
              downloaderMode === 'media'
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                : 'text-zinc-400 border border-transparent hover:text-zinc-100'
            }`}
          >
            <Video className="h-3.5 w-3.5" />
            Vídeos &amp; Áudio
          </button>
          <button
            type="button"
            onClick={() => setDownloaderMode('images')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
              downloaderMode === 'images'
                ? 'bg-sky-500/20 text-sky-300 border border-sky-500/35'
                : 'text-zinc-400 border border-transparent hover:text-zinc-100'
            }`}
          >
            <ImageIcon className="h-3.5 w-3.5" />
            Imagens do site (Lote)
          </button>
          <button
            type="button"
            onClick={() => smZipInputRef.current?.click()}
            disabled={smZipUploading !== null || (vaultMode !== 'none' && !status?.vault_unlocked)}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium text-zinc-400 border border-transparent hover:text-zinc-100 transition disabled:opacity-40"
            title="Importar um .ZIP baixado do Sua Música e aplicar capa 500×500 + ID3v2.3 automaticamente"
          >
            {smZipUploading !== null ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
            ) : (
              <Disc3 className="h-3.5 w-3.5 text-amber-400" />
            )}
            {smZipUploading !== null ? `Enviando ${smZipUploading}%` : 'Importar CD .ZIP'}
          </button>
          <input
            ref={smZipInputRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={(e) => handleImportSuaMusicaZip(e.target.files?.[0])}
          />
        </div>

        {downloaderMode === 'media' ? (
          <form onSubmit={handleProbe} className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Link2 className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
              <input
                type="url"
                className="input-dark pl-10 text-sm"
                placeholder="Cole o link do YouTube, Instagram, TikTok, Sua Música ou site com vídeo..."
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={probing || !url.trim()}
                className="btn-secondary flex-1 sm:flex-none px-4"
              >
                {probing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Search className="h-4 w-4" />
                )}
                Analisar
              </button>
              <button
                type="button"
                disabled={submitting || !url.trim() || (vaultMode !== 'none' && !status?.vault_unlocked)}
                onClick={() => handleStartDownload()}
                className="btn-primary flex-1 sm:flex-none px-4"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                Baixar Agora
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-3">
            <form onSubmit={handleProbeImages} className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Globe className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                <input
                  type="url"
                  className="input-dark pl-10 text-sm"
                  placeholder="Cole a URL da página/galeria para extrair imagens..."
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={imageProbing || !url.trim()}
                  className="btn-secondary flex-1 sm:flex-none px-4"
                >
                  {imageProbing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Search className="h-4 w-4" />
                  )}
                  Buscar Imagens
                </button>
                {imageProbe && (
                  <button
                    type="button"
                    disabled={
                      submitting ||
                      selectedImages.size === 0 ||
                      (vaultMode !== 'none' && !status?.vault_unlocked)
                    }
                    onClick={handleDownloadSelectedImages}
                    className="btn-primary flex-1 sm:flex-none px-4"
                  >
                    {submitting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Download className="h-4 w-4" />
                    )}
                    Baixar ({selectedImages.size})
                  </button>
                )}
              </div>
            </form>

            {imageProbe && (
              <div className="rounded-2xl border border-sky-500/25 bg-[#0A0D14]/90 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-zinc-100 truncate max-w-md">
                      {imageProbe.title}
                    </div>
                    <div className="text-[11px] text-zinc-400">
                      {selectedImages.size} de {imageProbe.total} imagem(ns) selecionada(s)
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedImages(new Set(filteredScrapedImages.map((i) => i.url)))
                      }
                      className="btn-secondary py-1 px-2.5 text-[11px]"
                    >
                      Todas
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedImages(new Set())}
                      className="btn-secondary py-1 px-2.5 text-[11px]"
                    >
                      Limpar
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1">
                    {['all', 'jpg', 'png', 'webp', 'gif'].map((ext) => {
                      const count =
                        ext === 'all'
                          ? imageProbe.images.length
                          : imageProbe.images.filter((i) => i.ext === ext).length;
                      if (ext !== 'all' && count === 0) return null;
                      return (
                        <button
                          key={ext}
                          type="button"
                          onClick={() => setImageExtFilter(ext)}
                          className={`rounded-lg border px-2 py-0.5 text-[10px] font-mono uppercase transition ${
                            imageExtFilter === ext
                              ? 'border-sky-500/40 bg-sky-500/20 text-sky-200'
                              : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {ext === 'all' ? `Todas (${count})` : `${ext} (${count})`}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-300">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={imageCreateSubfolder}
                        onChange={(e) => setImageCreateSubfolder(e.target.checked)}
                        className="h-3.5 w-3.5 accent-emerald-500"
                      />
                      <span>Criar subpasta:</span>
                    </label>
                    {imageCreateSubfolder && (
                      <input
                        className="input-dark py-1 px-2 font-mono text-[11px] w-44"
                        value={imageSubfolder}
                        onChange={(e) => setImageSubfolder(e.target.value)}
                        placeholder="nome_da_pasta"
                      />
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-6 gap-2 max-h-80 overflow-y-auto overscroll-contain pr-0.5">
                  {filteredScrapedImages.map((img) => {
                    const checked = selectedImages.has(img.url);
                    const failed = failedPreviewUrls.has(img.url);
                    return (
                      <button
                        key={img.url}
                        type="button"
                        onClick={() =>
                          setSelectedImages((prev) => {
                            const next = new Set(prev);
                            if (next.has(img.url)) next.delete(img.url);
                            else next.add(img.url);
                            return next;
                          })
                        }
                        className={`group relative overflow-hidden rounded-xl border text-left transition ${
                          checked
                            ? 'border-sky-400/70 ring-1 ring-sky-400/40 bg-sky-500/10'
                            : 'border-white/[0.08] bg-white/[0.03] hover:border-white/25'
                        }`}
                      >
                        <div className="relative aspect-square w-full overflow-hidden bg-black/40 flex items-center justify-center">
                          {!failed ? (
                            <img
                              src={api.imagePreviewProxyUrl(img.url, img.referer)}
                              alt={img.alt || img.filename}
                              loading="lazy"
                              decoding="async"
                              onError={() =>
                                setFailedPreviewUrls((prev) => new Set(prev).add(img.url))
                              }
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <ImageIcon className="h-6 w-6 text-zinc-500" />
                          )}
                          <span
                            className={`absolute top-1.5 left-1.5 flex h-5 w-5 items-center justify-center rounded-md border ${
                              checked
                                ? 'border-sky-300 bg-sky-500 text-white'
                                : 'border-white/40 bg-black/60 text-transparent'
                            }`}
                          >
                            <Check className="h-3 w-3" strokeWidth={3} />
                          </span>
                          <span className="preserve-dark absolute bottom-1 right-1 rounded bg-black/70 px-1 py-0.5 font-mono text-[9px] uppercase text-white">
                            {img.ext}
                          </span>
                        </div>
                        <div className="px-1.5 py-1">
                          <div className="truncate font-mono text-[9px] text-zinc-200">
                            {img.filename}
                          </div>
                          {img.width && img.height && (
                            <div className="font-mono text-[8px] text-zinc-500">
                              {img.width}×{img.height}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Preview após análise */}
        {probe && (
          <div className="rounded-2xl border border-emerald-500/20 bg-[#0A0D14]/90 p-4 space-y-3">
            <div className="flex flex-col sm:flex-row gap-4">
              {probe.thumbnail && (
                <img
                  src={probe.thumbnail}
                  alt={probe.title}
                  className="h-28 w-full sm:w-48 shrink-0 rounded-xl object-cover bg-black/50"
                />
              )}
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 border border-emerald-500/25 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                    {probe.engine === 'yt-dlp' ? (
                      <Sparkles className="h-3 w-3" />
                    ) : (
                      <Globe className="h-3 w-3" />
                    )}
                    {probe.extractor}
                  </span>
                  {probe.is_playlist && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-sky-500/15 border border-sky-500/25 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                      <ListVideo className="h-3 w-3" />
                      Playlist ({probe.playlist_count || '?'})
                    </span>
                  )}
                  {probe.duration != null && (
                    <span className="rounded-md bg-white/[0.06] px-2 py-0.5 text-[10px] font-mono text-zinc-300">
                      {formatDuration(Math.round(probe.duration))}
                    </span>
                  )}
                  {probe.resolution && (
                    <span className="rounded-md bg-violet-500/15 border border-violet-500/30 px-2 py-0.5 text-[10px] font-mono font-medium text-violet-200">
                      {probe.resolution}
                    </span>
                  )}
                </div>
                {probe.available_resolutions && probe.available_resolutions.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 text-[10px] font-mono text-zinc-400">
                    <span>Disponível:</span>
                    {probe.available_resolutions.map((r) => (
                      <span
                        key={r}
                        className="rounded bg-white/[0.05] px-1.5 py-0.5 text-zinc-300"
                      >
                        {r}
                      </span>
                    ))}
                  </div>
                )}
                <h3 className="text-sm font-semibold text-zinc-100 line-clamp-2">
                  {probe.title}
                </h3>
                {probe.uploader && (
                  <p className="text-xs text-zinc-400 truncate">{probe.uploader}</p>
                )}
              </div>
            </div>

            {probe.engine === 'suamusica' && probe.suamusica_album && (
              <div className="space-y-3 pt-2.5 border-t border-white/[0.08]">
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.08] p-3 text-xs text-amber-100 space-y-1.5">
                  <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                    <Disc3 className="h-3.5 w-3.5" />
                    Álbum do Sua Música pronto para importar
                  </div>
                  <p className="text-[11px] leading-relaxed text-amber-100/85">
                    O Sua Música protege o download do <code className="font-mono">.ZIP</code> com verificação anti-bot (reCAPTCHA) no navegador. Faça em 2 cliques:
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <a
                      href={probe.suamusica_album.album_url || probe.url}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-secondary py-1.5 px-3 text-xs border-amber-400/40 text-amber-200 hover:bg-amber-500/15"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      1. Abrir no Sua Música (baixar .ZIP)
                    </a>
                    <button
                      type="button"
                      disabled={smZipUploading !== null || (vaultMode !== 'none' && !status?.vault_unlocked)}
                      onClick={() => smZipInputRef.current?.click()}
                      className="btn-primary py-1.5 px-3 text-xs"
                    >
                      {smZipUploading !== null ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Upload className="h-3.5 w-3.5" />
                      )}
                      {smZipUploading !== null
                        ? `Enviando ${smZipUploading}%...`
                        : '2. Importar .ZIP (+ Capa e ID3v2.3)'}
                    </button>
                  </div>
                </div>
                {probe.suamusica_album.tracks.length > 0 && (
                  <div className="max-h-36 overflow-y-auto rounded-xl border border-white/[0.06] bg-black/25 p-2.5">
                    <div className="text-[10px] font-mono uppercase text-zinc-400 mb-1.5">
                      Faixas ({probe.suamusica_album.track_count})
                    </div>
                    <ol className="space-y-0.5 text-[11px] text-zinc-300 font-mono">
                      {probe.suamusica_album.tracks.map((t, i) => (
                        <li key={`${i}-${t}`} className="truncate">
                          <span className="text-zinc-500 mr-1.5">{String(i + 1).padStart(2, '0')}.</span>
                          {t}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </div>
            )}

            {probe.engine === 'scraper' && probe.media_items.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[11px] font-medium text-zinc-400">
                    Mídias encontradas pelo scraper ({probe.media_items.length}):
                  </div>
                  {probe.media_items.length > 1 && (
                    <button
                      type="button"
                      disabled={submitting || (vaultMode !== 'none' && !status?.vault_unlocked)}
                      onClick={() => handleStartDownload(undefined, true)}
                      className="btn-secondary py-1 px-2.5 text-[11px] border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/15"
                    >
                      <Download className="h-3 w-3" />
                      Baixar todos ({probe.media_items.length}) em pasta
                    </button>
                  )}
                </div>
                <div className="max-h-40 overflow-y-auto space-y-1">
                  {probe.media_items.map((item) => (
                    <label
                      key={item.url}
                      className={`flex items-center gap-2.5 rounded-xl border px-3 py-2 text-xs cursor-pointer transition ${
                        selectedScrapedUrl === item.url
                          ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                          : 'bg-white/[0.03] border-white/[0.06] text-zinc-300 hover:bg-white/[0.06]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="scrapedItem"
                        checked={selectedScrapedUrl === item.url}
                        onChange={() => setSelectedScrapedUrl(item.url)}
                        className="accent-emerald-500"
                      />
                      <span
                        className={`uppercase text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0 ${
                          item.kind === 'embed'
                            ? 'bg-violet-500/20 text-violet-300'
                            : item.kind === 'stream'
                            ? 'bg-sky-500/20 text-sky-300'
                            : 'bg-white/[0.06] text-zinc-400'
                        }`}
                      >
                        {item.kind}
                      </span>
                      <span className="truncate font-mono">{item.label}</span>
                      {item.engine === 'yt-dlp' && (
                        <span className="ml-auto text-[10px] text-emerald-300/80 font-mono shrink-0">
                          yt-dlp
                        </span>
                      )}
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Formato (apenas modo Vídeos & Áudio) & Pasta Destino */}
        <div className={`grid grid-cols-1 ${downloaderMode === 'media' ? 'lg:grid-cols-2' : ''} gap-4 pt-1`}>
          {downloaderMode === 'media' && (
          <div>
            <div className="mb-2 text-[11px] font-medium text-zinc-400">
              Formato / Qualidade
            </div>
            <div className="flex flex-wrap gap-1.5">
              {QUALITY_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setQuality(opt.id)}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                    quality === opt.id
                      ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                      : 'bg-white/[0.04] border-white/[0.07] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {opt.kind === 'audio' ? (
                    <Music className="h-3.5 w-3.5" />
                  ) : (
                    <Video className="h-3.5 w-3.5" />
                  )}
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          )}

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-medium text-zinc-400">Salvar em</div>
              {status?.can_vault && (
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => setVaultMode('none')}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10px] font-medium transition ${
                      vaultMode === 'none'
                        ? 'bg-sky-500/15 border-sky-500/35 text-sky-300'
                        : 'bg-white/[0.03] border-white/[0.08] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <FolderOpen className="h-3 w-3" />
                    Pasta
                  </button>
                  <button
                    type="button"
                    onClick={() => setVaultMode('open')}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10px] font-medium transition ${
                      vaultMode === 'open'
                        ? 'bg-amber-500/15 border-amber-500/35 text-amber-200'
                        : 'bg-white/[0.03] border-white/[0.08] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <Lock className="h-3 w-3" />
                    Cofre (Isolado)
                  </button>
                  <button
                    type="button"
                    onClick={() => setVaultMode('encrypted')}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10px] font-medium transition ${
                      vaultMode === 'encrypted'
                        ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                        : 'bg-white/[0.03] border-white/[0.08] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <ShieldCheck className="h-3 w-3" />
                    Cofre (AES-256)
                  </button>
                </div>
              )}
            </div>

            {vaultMode === 'none' ? (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-1.5">
                  {(status?.destinations || []).map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => {
                        setDestination(d.path);
                        setShowDirSuggest(false);
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                        destination === d.path
                          ? 'bg-sky-500/15 border-sky-500/35 text-sky-300'
                          : 'bg-white/[0.04] border-white/[0.07] text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      {d.label}
                    </button>
                  ))}
                </div>
                <div className="relative">
                  <input
                    className="input-dark font-mono text-xs py-2"
                    placeholder="Ou digite uma pasta personalizada (ex: ~/Downloads/...)"
                    value={destination}
                    onFocus={() => setShowDirSuggest(true)}
                    onBlur={() => setTimeout(() => setShowDirSuggest(false), 180)}
                    onChange={(e) => {
                      setDestination(e.target.value);
                      setShowDirSuggest(true);
                    }}
                  />
                  {showDirSuggest && dirSuggestions.length > 0 && (
                    <div className="absolute left-0 right-0 z-20 mt-1 max-h-44 overflow-y-auto rounded-xl border border-white/[0.1] bg-[#0B0E15]/95 p-1 shadow-xl backdrop-blur-xl">
                      {dirSuggestions.map((dir) => (
                        <button
                          key={dir}
                          type="button"
                          onMouseDown={(ev) => {
                            ev.preventDefault();
                            setDestination(dir.endsWith('/') ? dir : `${dir}/`);
                            setShowDirSuggest(true);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono text-[11px] text-zinc-200 hover:bg-sky-500/15 hover:text-sky-200"
                        >
                          <FolderOpen className="h-3 w-3 shrink-0 text-sky-400" />
                          <span className="truncate">{dir}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : !status?.vault_unlocked ? (
              <InlineVaultUnlock
                configured={Boolean(status?.vault_configured)}
                onUnlocked={handleVaultUnlocked}
                onOpenVaultTab={onOpenTab ? () => onOpenTab('vault') : undefined}
                message="Cofre trancado. Destranque aqui mesmo para baixar direto nele:"
              />
            ) : vaultMode === 'open' ? (
              <div className="space-y-2 rounded-xl border border-amber-500/20 bg-amber-500/5 p-3">
                <div className="text-[11px] text-amber-200">
                  Subpasta no Espaço Isolado do Cofre
                </div>
                <select
                  className="input-dark text-xs py-2"
                  value={vaultSubpath}
                  onChange={(e) => setVaultSubpath(e.target.value)}
                >
                  <option value="">Raiz do Cofre (/)</option>
                  {vaultDirs
                    .filter((d) => d && d !== '.')
                    .map((d) => (
                      <option key={d} value={d}>
                        /{d}
                      </option>
                    ))}
                </select>
                <label className="flex items-start gap-2 pt-1 text-[11px] text-amber-100/90 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={vaultAutoEncrypt}
                    onChange={(e) => setVaultAutoEncrypt(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 accent-emerald-500 shrink-0"
                  />
                  <span>
                    Ao concluir, mover automaticamente para <strong>Opção B (AES-256)</strong> e remover a cópia temporária da Opção A.
                  </span>
                </label>
              </div>
            ) : (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-200">
                <ShieldCheck className="h-4 w-4 shrink-0" />
                <span>
                  O arquivo será baixado em área temporária privada, criptografado com AES-256-GCM e o temporário será apagado automaticamente.
                </span>
              </div>
            )}
          </div>
        </div>

        {downloaderMode === 'media' && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.06]">
          <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-300">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={allowPlaylist}
                onChange={(e) => setAllowPlaylist(e.target.checked)}
                className="h-4 w-4 accent-emerald-500"
              />
              Baixar playlist inteira (cria subpasta automática)
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={subtitles}
                onChange={(e) => setSubtitles(e.target.checked)}
                className="h-4 w-4 accent-emerald-500"
              />
              Baixar legendas (PT/EN)
            </label>
          </div>
        </div>
        )}
      </div>

      {/* Fila e Histórico */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-zinc-100">
              Fila & Histórico ({jobs.length})
            </h3>
            <p className="text-xs text-zinc-400">
              Até 2 downloads simultâneos · verificação automática de integridade ao concluir
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {jobs.some((j) => j.status === 'done') && (
              <button
                type="button"
                disabled={verifyingIntegrity}
                onClick={async () => {
                  setVerifyingIntegrity(true);
                  try {
                    const res = await api.verifyDownloaderIntegrity();
                    onNotify(
                      res.corrupted_count > 0 ? 'err' : 'ok',
                      `Integridade: ${res.ok_count} íntegro(s)` +
                        (res.corrupted_count > 0 ? ` · ${res.corrupted_count} corrompido(s)` : '') +
                        (res.missing_count > 0 ? ` · ${res.missing_count} ausente(s)` : '') +
                        (res.encrypted_count > 0 ? ` · ${res.encrypted_count} AES-256` : '')
                    );
                    await refreshJobs();
                  } catch (err) {
                    handleError(err);
                  } finally {
                    setVerifyingIntegrity(false);
                  }
                }}
                className="btn-secondary py-1.5 px-3 text-xs disabled:opacity-50"
                title="Verifica se os downloads antigos (e do Cofre se destrancado) estão íntegros e decodificáveis"
              >
                {verifyingIntegrity ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                )}
                <span>{verifyingIntegrity ? 'Verificando...' : 'Verificar integridade'}</span>
              </button>
            )}
            {jobs.some((j) => ['done', 'error', 'canceled'].includes(j.status)) && (
              <button
                type="button"
                onClick={handleClearHistory}
                className="btn-secondary py-1.5 px-3 text-xs"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Limpar histórico
              </button>
            )}
          </div>
        </div>

        {(() => {
          const corruptedJobs = jobs.filter(
            (j) => j.status === 'done' && j.integrity === 'corrupted' && (j.source_url || j.url)
          );
          if (corruptedJobs.length === 0) return null;
          return (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 text-xs">
              <div className="flex items-center gap-2 text-red-200">
                <AlertTriangle className="h-4 w-4 text-red-400 shrink-0" />
                <span>
                  <strong>{corruptedJobs.length}</strong> download(s) corrompido(s) detectado(s).
                  Os arquivos quebrados irão para a Lixeira antes de rebaixar.
                </span>
              </div>
              <button
                type="button"
                disabled={redownloadingId !== null}
                onClick={async () => {
                  setRedownloadingId('__all__');
                  let started = 0;
                  let failed = 0;
                  for (const cj of corruptedJobs) {
                    try {
                      await api.redownloadCorruptedJob(cj.id);
                      started += 1;
                    } catch {
                      failed += 1;
                    }
                  }
                  setRedownloadingId(null);
                  onNotify(
                    failed > 0 ? 'err' : 'ok',
                    `${started} re-download(s) enfileirado(s)${failed > 0 ? ` · ${failed} falha(s)` : ''}.`
                  );
                  await refreshJobs();
                }}
                className="btn-danger py-1.5 px-3 text-xs inline-flex items-center gap-1.5 shrink-0"
              >
                {redownloadingId === '__all__' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                Rebaixar todos ({corruptedJobs.length})
              </button>
            </div>
          );
        })()}

        <div className="space-y-2.5">
          {jobs.map((job) => {
            const active = ['queued', 'downloading', 'processing'].includes(job.status);
            const badge = JOB_BADGES[job.status] || JOB_BADGES.queued;

            return (
              <div key={job.id} className="glass-card p-4">
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  {job.thumbnail && (
                    <img
                      src={job.thumbnail}
                      alt={job.title}
                      className="h-14 w-24 shrink-0 rounded-lg object-cover bg-black/50"
                    />
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-zinc-100 max-w-[460px]">
                        {job.title}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}
                      >
                        {job.status === 'done' && <CheckCircle2 className="h-3 w-3" />}
                        {job.status === 'error' && <XCircle className="h-3 w-3" />}
                        {active && <Loader2 className="h-3 w-3 animate-spin" />}
                        {badge.label}
                      </span>
                      {job.in_vault && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                          <Lock className="h-2.5 w-2.5" />
                          {job.in_vault === 'encrypted' ? 'Cofre (AES-256)' : 'Cofre (Isolado)'}
                        </span>
                      )}
                      {(job.vault_auto_encrypt || job.auto_encrypted) && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                          <ShieldCheck className="h-2.5 w-2.5" />
                          {job.auto_encrypted ? 'Movido → AES-256' : 'Auto → AES-256'}
                        </span>
                      )}
                      {job.status === 'done' && job.integrity === 'ok' && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                          <ShieldCheck className="h-2.5 w-2.5" />
                          Íntegro
                        </span>
                      )}
                      {job.status === 'done' && job.integrity === 'corrupted' && (
                        <span
                          className="inline-flex items-center gap-1 rounded-full border border-red-500/40 bg-red-500/20 px-2 py-0.5 text-[10px] font-semibold text-red-200"
                          title={job.integrity_error || 'Arquivo corrompido'}
                        >
                          <AlertTriangle className="h-2.5 w-2.5" />
                          Corrompido
                        </span>
                      )}
                      {job.status === 'done' && job.integrity === 'missing' && (
                        <span
                          className="inline-flex items-center gap-1 rounded-full border border-white/[0.1] bg-white/[0.05] px-2 py-0.5 text-[10px] font-medium text-zinc-400"
                          title={job.integrity_error || 'Arquivo não encontrado'}
                        >
                          Ausente
                        </span>
                      )}
                      <span className="rounded-md bg-white/[0.05] px-1.5 py-0.5 text-[10px] font-mono text-zinc-400">
                        {job.quality}
                      </span>
                      {job.resolution && job.quality !== 'mp3' && job.quality !== 'm4a' && (
                        <span className="rounded-md border border-violet-500/30 bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-mono font-medium text-violet-200">
                          {job.resolution}
                        </span>
                      )}
                    </div>

                    {active && (
                      <div className="mt-2.5 space-y-1">
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              job.status === 'processing' ? 'bg-amber-400 animate-pulse' : 'bg-emerald-400'
                            }`}
                            style={{ width: `${Math.min(100, job.progress)}%` }}
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono text-zinc-400">
                          <span>{job.progress.toFixed(1)}%</span>
                          {job.speed && <span>{job.speed}</span>}
                          {job.eta && <span>ETA {job.eta}</span>}
                          {job.size && <span>{job.size}</span>}
                        </div>
                      </div>
                    )}

                    {!active && (
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-zinc-400 font-mono">
                        <span>{job.extractor}</span>
                        {job.size && <span>{job.size}</span>}
                        <span className="truncate max-w-[300px] text-zinc-500" title={job.destination}>
                          {job.destination}
                        </span>
                      </div>
                    )}

                    {(job.source_url || job.url) && (
                      <div className="mt-1 flex items-center gap-1.5 text-[11px] text-zinc-500 min-w-0">
                        <Link2 className="h-3 w-3 shrink-0 text-zinc-500" />
                        <a
                          href={job.source_url || job.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="truncate font-mono hover:text-sky-300 transition"
                          title={job.source_url || job.url}
                        >
                          {job.source_url || job.url}
                        </a>
                        <button
                          type="button"
                          onClick={() => handleCopyUrl(job.source_url || job.url)}
                          className="shrink-0 rounded p-0.5 text-zinc-500 hover:bg-white/[0.07] hover:text-zinc-200"
                          title="Copiar link original"
                        >
                          <Copy className="h-3 w-3" />
                        </button>
                        <a
                          href={job.source_url || job.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shrink-0 rounded p-0.5 text-zinc-500 hover:bg-white/[0.07] hover:text-sky-300"
                          title="Abrir link no navegador"
                        >
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    )}

                    {job.error && (
                      <div className="mt-1.5 text-[11px] text-red-300 line-clamp-2">
                        {job.error}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {job.status === 'done' && job.in_vault && (onOpenVault || onOpenTab) && (
                      <button
                        type="button"
                        onClick={() => {
                          if (onOpenVault) {
                            onOpenVault({
                              mode: job.in_vault === 'encrypted' ? 'encrypted' : 'open',
                              path: job.in_vault === 'open' ? job.vault_subpath || '' : '',
                              highlight: job.in_vault === 'open' ? job.vault_filename || undefined : undefined,
                            });
                          } else if (onOpenTab) {
                            onOpenTab('vault');
                          }
                        }}
                        className="btn-secondary py-1.5 px-3 text-xs border-amber-500/35 text-amber-200 hover:bg-amber-500/15"
                        title={
                          job.in_vault === 'encrypted'
                            ? 'Abrir na aba Criptografado (AES-256)'
                            : job.vault_filename
                            ? `Ir para ${job.vault_filename} no Cofre`
                            : `Abrir ${job.destination} no Cofre`
                        }
                      >
                        <Lock className="h-3.5 w-3.5" />
                        <span>Abrir no Cofre</span>
                      </button>
                    )}
                    {job.status === 'done' && !job.in_vault && (
                      <button
                        type="button"
                        onClick={() => {
                          const fname =
                            job.filename ||
                            (job.filepath ? job.filepath.split('/').pop() : undefined);
                          onOpenFolder(job.destination, fname);
                        }}
                        className="btn-secondary py-1.5 px-3 text-xs"
                        title="Abrir pasta e destacar o arquivo baixado"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        <span>Abrir Pasta</span>
                      </button>
                    )}
                    {!active && (job.source_url || job.url) && (
                      <>
                        {job.integrity === 'corrupted' ? (
                          <button
                            type="button"
                            disabled={redownloadingId !== null}
                            onClick={async () => {
                              setRedownloadingId(job.id);
                              try {
                                await api.redownloadCorruptedJob(job.id);
                                onNotify('ok', 'Arquivo quebrado enviado à Lixeira e novo download iniciado.');
                                await refreshJobs();
                              } catch (err) {
                                handleError(err);
                              } finally {
                                setRedownloadingId(null);
                              }
                            }}
                            className="btn-danger py-1.5 px-2.5 text-xs"
                            title="Move o arquivo corrompido para a Lixeira e baixa novamente"
                          >
                            {redownloadingId === job.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <RotateCcw className="h-3.5 w-3.5" />
                            )}
                            <span>Corrigir</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => handleRedownload(job)}
                            className="btn-secondary py-1.5 px-2.5 text-xs"
                            title="Baixar novamente com este link"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span className="hidden md:inline">Baixar de novo</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const link = job.source_url || job.url;
                            setUrl(link);
                            setProbe(null);
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                          }}
                          className="rounded-lg p-2 text-zinc-400 hover:bg-white/[0.07] hover:text-zinc-100"
                          title="Carregar link no formulário acima"
                        >
                          <Link2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                    {active && (
                      <button
                        type="button"
                        onClick={() => handleCancel(job.id)}
                        className="btn-danger py-1.5 px-3 text-xs"
                      >
                        Cancelar
                      </button>
                    )}
                    {!active && (
                      <button
                        type="button"
                        onClick={() => handleDelete(job.id)}
                        className="rounded-lg p-2 text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
                        title="Remover do histórico"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}

          {jobs.length === 0 && (
            <div className="glass-card p-10 text-center text-sm text-zinc-500">
              Nenhum download ainda. Cole um link acima para começar!
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
