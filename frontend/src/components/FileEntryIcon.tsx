import {
  Archive,
  File as FileIcon,
  FileCode,
  FileText,
  Film,
  Folder,
  Image as ImageIcon,
  Music,
} from 'lucide-react';
import type { FileEntry } from '../lib/types';

export const VIDEO_EXTS = /\.(mp4|mkv|avi|mov|webm|m4v|wmv|flv)$/i;
export const SUB_EXTS = /\.(srt|vtt|ass|sub)$/i;

export function formatShortDate(ts: number): string {
  try {
    return new Date(ts * 1000).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

export function FileEntryIcon({
  entry,
  className = 'h-5 w-5 shrink-0',
}: {
  entry: FileEntry;
  className?: string;
}) {
  if (entry.is_dir) return <Folder className={`${className} text-amber-400`} />;
  if (entry.is_image) return <ImageIcon className={`${className} text-sky-400`} />;
  if (entry.is_video || VIDEO_EXTS.test(entry.name)) {
    return <Film className={`${className} text-emerald-400`} />;
  }
  if (entry.is_audio) return <Music className={`${className} text-pink-400`} />;
  if (entry.is_archive) return <Archive className={`${className} text-orange-400`} />;
  if (SUB_EXTS.test(entry.name)) return <FileText className={`${className} text-violet-400`} />;
  if (entry.editable) return <FileCode className={`${className} text-zinc-300`} />;
  return <FileIcon className={`${className} text-zinc-500`} />;
}
