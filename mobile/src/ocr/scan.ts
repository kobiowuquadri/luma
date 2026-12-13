import { File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import type { SQLiteDatabase } from 'expo-sqlite';
import { isOcrAvailable, ocrEngine, recognizeImage } from '../../modules/luma-ocr';
import { readPage } from '@/ask/api';
import { clearReadingAnswers } from '@/db/messages';
import { insertReading, replaceReadingText, type Reading } from '@/db/readings';
import { deleteCacheFile, deleteReadingFiles, readingFile } from '@/lib/files';
import { formatWhen } from '@/lib/format';
import { newId } from '@/lib/ids';
import { adviseCapture, type CaptureAdvice, type CaptureKind } from './advice';
import { buildDocument, buildOnlineDocument, documentText, suggestTitle, type DocStats, type ReadingDocument } from './layout';

/**
 * "device": ML Kit on the phone, offline (default).
 * "online": LUMA's page reader for handwriting and maths; uploads the photo.
 */
export type ReadEngine = 'device' | 'online';

/** Long edge of the photo sent for online reading: sharp enough for handwriting, small enough for mobile data. */
const ONLINE_MAX_DIMENSION = 2200;

export type PickSource = 'camera' | 'library';

export type PickOutcome =
  | { kind: 'picked'; uri: string }
  | { kind: 'cancelled' }
  | { kind: 'denied'; canAskAgain: boolean }
  | { kind: 'error'; message: string };

/** Photograph a page or board, or choose an existing image. */
export async function pickImage(source: PickSource): Promise<PickOutcome> {
  try {
    if (source === 'camera') {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) return { kind: 'denied', canAskAgain: perm.canAskAgain };
      const r = await ImagePicker.launchCameraAsync({ mediaTypes: 'images', quality: 0.92, exif: false, allowsEditing: false });
      if (r.canceled || !r.assets?.[0]) return { kind: 'cancelled' };
      return { kind: 'picked', uri: r.assets[0].uri };
    }
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: 'images', quality: 1, exif: false, allowsEditing: false });
    if (r.canceled || !r.assets?.[0]) return { kind: 'cancelled' };
    return { kind: 'picked', uri: r.assets[0].uri };
  } catch (e) {
    return { kind: 'error', message: e instanceof Error ? e.message : 'The camera or gallery could not be opened.' };
  }
}

/**
 * Android can stop LUMA while the camera app is open. The picker keeps the
 * photo; this recovers it when LUMA starts again.
 */
export async function recoverPendingPhoto(): Promise<string | null> {
  try {
    const r = await ImagePicker.getPendingResultAsync();
    if (r && 'assets' in r && !r.canceled && r.assets?.[0]) return r.assets[0].uri;
  } catch {
    // Nothing pending.
  }
  return null;
}

export interface ScanResult {
  readingId: string | null;
  advice: CaptureAdvice | null;
  stats: DocStats;
  durationMs: number;
}

export class OcrUnavailableError extends Error {
  constructor() {
    super('Scanning needs the LUMA Android app (APK or development build). It is not available in Expo Go.');
  }
}

/**
 * Read an image and save it as a reading.
 *
 * With the "device" engine nothing leaves the phone. With "online" the
 * upright, metadata-free copy of the photo is uploaded to the LUMA server.
 * Empty results are not saved. The source file is deleted only when a
 * reading was saved, so the student can retry the same photo with the other
 * engine; the caller deletes it otherwise.
 */
export async function processImage(
  db: SQLiteDatabase,
  sourceUri: string,
  kind: CaptureKind,
  opts: { keepSource?: boolean; engine?: ReadEngine; requestId?: string } = {},
): Promise<ScanResult> {
  if (!isOcrAvailable) throw new OcrUnavailableError();
  const engine = opts.engine ?? 'device';
  const id = newId();
  const target = readingFile(id, 'source.jpg');
  let saved = false;
  try {
    // The native step also makes the photo upright and strips its metadata,
    // so it runs before an upload too.
    const maxDim = engine === 'online' ? ONLINE_MAX_DIMENSION : kind === 'board' ? 3600 : 3000;
    const raw = await recognizeImage(sourceUri, target.uri, maxDim);
    let doc: ReadingDocument;
    let title: string | null = null;
    if (engine === 'online') {
      const page = await readPage(target, kind, opts.requestId ?? newId());
      doc = buildOnlineDocument(page, { width: raw.width, height: raw.height, quality: raw.quality });
      title = page.title.trim() || null;
    } else {
      doc = buildDocument(raw, ocrEngine);
    }
    const advice = adviseCapture(raw.quality, doc.stats, kind);
    if (doc.stats.wordCount === 0) {
      deleteReadingFiles(id);
      return { readingId: null, advice, stats: doc.stats, durationMs: raw.durationMs };
    }
    const fallback = `${kind === 'board' ? 'Board' : 'Page'}, ${formatWhen(Date.now())}`;
    await insertReading(db, {
      id,
      title: title ?? suggestTitle(doc, fallback),
      kind,
      imageFile: 'source.jpg',
      imageWidth: raw.width,
      imageHeight: raw.height,
      doc,
      plainText: documentText(doc),
    });
    saved = true;
    // Online results are checked against the photo by the student, so only
    // offline scans get retake advice about uncertain words.
    return { readingId: id, advice: engine === 'online' ? null : advice, stats: doc.stats, durationMs: raw.durationMs };
  } catch (e) {
    deleteReadingFiles(id);
    throw e;
  } finally {
    // Keep classroom photos only in LUMA's private folder.
    if (saved && !opts.keepSource) deleteCacheFile(sourceUri);
  }
}

/**
 * Read a saved reading's photo again with the online page reader and replace
 * its text. Answers and audio made from the old text are removed, because
 * their line numbers no longer match.
 */
export async function rereadOnline(db: SQLiteDatabase, reading: Reading, requestId: string): Promise<{ lineCount: number; title: string }> {
  if (!isOcrAvailable) throw new OcrUnavailableError();
  if (!reading.imageUri) throw new Error('The photo of this reading is no longer on this phone.');
  const tmp = new File(Paths.cache, `reread-${reading.id}.jpg`);
  try {
    const raw = await recognizeImage(reading.imageUri, tmp.uri, ONLINE_MAX_DIMENSION);
    const page = await readPage(tmp, reading.kind, requestId);
    const doc = buildOnlineDocument(page, { width: reading.imageWidth ?? raw.width, height: reading.imageHeight ?? raw.height, quality: raw.quality });
    if (doc.stats.wordCount === 0) throw new Error('LUMA could not find any writing in this photo. The text you had is kept.');
    // Keep a name the student chose; replace one LUMA made up from bad text.
    const autoTitle = suggestTitle(reading.doc, '') === reading.title;
    const title = autoTitle && page.title.trim() ? page.title.trim() : reading.title;
    await replaceReadingText(db, reading.id, { doc, plainText: documentText(doc), title });
    await clearReadingAnswers(db, reading.id);
    return { lineCount: doc.stats.lineCount, title };
  } finally {
    try {
      if (tmp.exists) tmp.delete();
    } catch {
      // Cache is cleaned up by the system eventually.
    }
  }
}
