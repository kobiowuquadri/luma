import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Asset } from 'expo-asset';
import { useSQLiteContext } from 'expo-sqlite';
import { isOcrAvailable } from '../../modules/luma-ocr';
import { ApiError } from '@/ask/api';
import { useOnline } from '@/ask/OnlineProvider';
import { announce } from '@/lib/a11y';
import { deleteCacheFile } from '@/lib/files';
import { newRequestId } from '@/lib/ids';
import type { CaptureAdvice, CaptureKind } from '@/ocr/advice';
import { pickImage, processImage, type PickSource, type ReadEngine } from '@/ocr/scan';
import { useTheme } from '@/theme/ThemeProvider';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { Banner, Card } from '@/ui/parts';
import { Screen } from '@/ui/Screen';
import { playGuidance } from '@/voice/guidance';

type Source = PickSource | 'sample' | 'pending';

type Phase =
  | { phase: 'intro' }
  | { phase: 'picking' }
  | { phase: 'processing' }
  | { phase: 'empty'; advice: CaptureAdvice | null }
  | { phase: 'cancelled' }
  | { phase: 'denied'; canAskAgain: boolean }
  | { phase: 'error'; message: string; retryable: boolean }
  | { phase: 'unavailable' };

const BOARD_TIPS = [
  'Stand where the board fills most of the screen.',
  'Move so window light or lamps do not reflect off the board.',
  'For a long board, scan it in parts. Each part is saved as its own reading.',
  'Diagrams stay on the photo. Open the photo in the reader to zoom in.',
];

/** The photo being read, kept until it is saved so Ask LUMA can try it if the phone could not. */
interface Photo {
  uri: string;
  keep: boolean;
  /** Reused when the same photo is sent again, so a retry is not paid twice. */
  requestId: string;
}

export default function ScanScreen() {
  const params = useLocalSearchParams<{ source?: string; kind?: string; uri?: string }>();
  const kind: CaptureKind = params.kind === 'board' ? 'board' : 'page';
  const initialSource: Source = (['camera', 'library', 'sample', 'pending'] as const).find((s) => s === params.source) ?? 'camera';
  const db = useSQLiteContext();
  const router = useRouter();
  const online = useOnline();
  const t = useTheme();
  const lang = t.profile.language;
  const spoken = t.profile.spokenGuidance;
  const [state, setState] = useState<Phase>(kind === 'board' && initialSource === 'camera' ? { phase: 'intro' } : { phase: 'picking' });
  const [lastSource, setLastSource] = useState<Source>(initialSource);
  // Every scan is read on the phone. 'online' only after the student asks LUMA to read the photo.
  const [engine, setEngine] = useState<ReadEngine>('device');
  const started = useRef(false);
  const photo = useRef<Photo | null>(null);
  // Mirrors photo.current for rendering.
  const [hasPhoto, setHasPhoto] = useState(false);

  const dropPhoto = useCallback(() => {
    if (photo.current && !photo.current.keep) deleteCacheFile(photo.current.uri);
    photo.current = null;
    setHasPhoto(false);
  }, []);

  // Leaving the screen deletes a photo that was not saved as a reading.
  useEffect(() => dropPhoto, [dropPhoto]);

  /** Read the current photo with an engine and open the result. */
  const read = useCallback(
    async (withEngine: ReadEngine) => {
      const p = photo.current;
      if (!p) return;
      setEngine(withEngine);
      setState({ phase: 'processing' });
      announce(withEngine === 'online' ? 'Sending the photo to Ask LUMA to read. This can take up to a minute.' : 'Reading the page on this phone. Please wait.');
      playGuidance(lang, 'reading_page', spoken);
      try {
        const res = await processImage(db, p.uri, kind, { keepSource: p.keep, engine: withEngine, requestId: p.requestId });
        if (!res.readingId) {
          setState({ phase: 'empty', advice: res.advice });
          if (res.advice) announce(`${res.advice.title}. ${res.advice.instruction}`);
          playGuidance(lang, res.advice?.promptId ?? 'no_text', spoken);
          return;
        }
        photo.current = null; // saved: processImage removed the cache copy
        setHasPhoto(false);
        announce(`Done. ${res.stats.lineCount} lines found.`);
        playGuidance(lang, 'scan_complete', spoken);
        router.replace({
          pathname: '/reading/[id]',
          params: { id: res.readingId, fresh: '1', ...(res.advice && !res.advice.blocking ? { advice: res.advice.reason } : {}) },
        });
      } catch (e) {
        const message = e instanceof Error && e.message ? e.message : 'Text recognition failed on this image.';
        const retryable = e instanceof ApiError ? e.retryable : true;
        // A changed request must not reuse the old key.
        if (e instanceof ApiError && e.code === 'idempotency_conflict' && photo.current) photo.current.requestId = newRequestId();
        setState({ phase: 'error', message, retryable });
        announce(`Reading did not work. ${message}`);
      }
    },
    [db, kind, lang, router, spoken],
  );

  const run = useCallback(
    async (src: Source) => {
      setLastSource(src);
      if (!isOcrAvailable) {
        setState({ phase: 'unavailable' });
        return;
      }
      dropPhoto();
      let uri: string | null = null;
      let keep = false;
      if (src === 'sample') {
        const asset = Asset.fromModule(require('../../assets/sample/handout.jpg'));
        await asset.downloadAsync();
        uri = asset.localUri;
        keep = true;
      } else if (src === 'pending') {
        uri = params.uri ?? null;
      } else {
        setState({ phase: 'picking' });
        if (src === 'camera') {
          playGuidance(lang, kind === 'board' ? 'board_tip' : 'take_photo', spoken);
          announce('Opening the camera.');
        }
        const r = await pickImage(src);
        if (r.kind === 'cancelled') {
          setState({ phase: 'cancelled' });
          announce(src === 'camera' ? 'No photo was taken.' : 'No image was chosen.');
          return;
        }
        if (r.kind === 'denied') {
          setState({ phase: 'denied', canAskAgain: r.canAskAgain });
          announce('Camera permission is off.');
          return;
        }
        if (r.kind === 'error') {
          setState({ phase: 'error', message: r.message, retryable: true });
          return;
        }
        uri = r.uri;
      }
      if (!uri) {
        setState({ phase: 'error', message: 'The image could not be found. Try again.', retryable: true });
        return;
      }
      photo.current = { uri, keep, requestId: newRequestId() };
      setHasPhoto(true);
      // A new photo is always read on the phone first.
      await read('device');
    },
    [dropPhoto, kind, lang, params.uri, read, spoken],
  );

  // Any button press counts as the start, so the automatic first run below
  // never launches the camera a second time.
  const begin = (src: Source) => {
    started.current = true;
    void run(src);
  };

  useEffect(() => {
    if (started.current || state.phase === 'intro') return;
    started.current = true;
    void run(initialSource);
  }, [initialSource, run, state.phase]);

  const canReadOnline = online.pageReading.available;
  const title = kind === 'board' ? 'Scan a board' : lastSource === 'library' ? 'Open an image' : 'Scan a page';
  const retakeButtons = (
    <View style={{ gap: t.space(3) }}>
      <Button size="large" icon="camera" label={kind === 'board' ? 'Photograph the board again' : 'Take a new photo'} onPress={() => begin('camera')} />
      <Button variant="secondary" icon="image" label="Choose an image instead" onPress={() => begin('library')} />
    </View>
  );
  const backHome = <Button variant="quiet" label="Back to home" onPress={() => router.replace('/')} />;
  // Offered only after the phone has tried, and only when the student chooses it.
  const askLumaToRead =
    hasPhoto && engine === 'device' && canReadOnline ? (
      <Card tone="soft">
        <AppText weight="bold">Handwriting or maths?</AppText>
        <AppText>
          You are online, so Ask LUMA can try to read handwriting, equations and diagrams from this photo. This sends the photo to the LUMA server, which asks OpenAI to read it. The LUMA server does not save the photo.
        </AppText>
        <Button variant="secondary" icon="math" label="Ask LUMA to read it" onPress={() => void read('online')} />
      </Card>
    ) : null;

  return (
    <Screen title={title}>
      {state.phase === 'intro' ? (
        <>
          <Card>
            <AppText weight="bold">Before you take the photo</AppText>
            {BOARD_TIPS.map((tip) => (
              <View key={tip} style={{ flexDirection: 'row', gap: t.space(2) }}>
                <View style={{ width: 6, borderRadius: 3, backgroundColor: t.palette.accent, marginVertical: 4 }} />
                <AppText style={{ flex: 1 }}>{tip}</AppText>
              </View>
            ))}
          </Card>
          <Button size="large" icon="camera" label="Open the camera" onPress={() => begin('camera')} />
          <Button variant="secondary" icon="image" label="Choose a photo of a board" onPress={() => begin('library')} />
        </>
      ) : null}

      {state.phase === 'picking' || state.phase === 'processing' ? (
        <View accessibilityLiveRegion="polite" style={{ alignItems: 'center', gap: t.space(4), paddingVertical: t.space(10) }}>
          <ActivityIndicator size="large" color={t.palette.accent} />
          <AppText variant="title" style={{ textAlign: 'center' }}>
            {state.phase === 'processing' ? (engine === 'online' ? 'Ask LUMA is reading the writing…' : 'Reading the page…') : 'Waiting for the photo…'}
          </AppText>
          {state.phase === 'processing' ? (
            <AppText tone="muted" style={{ textAlign: 'center' }}>
              {engine === 'online' ? 'This uses the internet and can take up to a minute.' : 'This happens on your phone and works without internet.'}
            </AppText>
          ) : null}
          {state.phase === 'picking' ? <Button variant="quiet" label="Cancel" onPress={() => router.back()} /> : null}
        </View>
      ) : null}

      {state.phase === 'empty' ? (
        <>
          <Banner
            tone="warning"
            title={state.advice?.title ?? 'No words were found'}
            message={state.advice?.instruction ?? 'Fill the screen with the page and keep the words the right way up. Then take the photo again.'}
          />
          {retakeButtons}
          {askLumaToRead}
          {backHome}
        </>
      ) : null}

      {state.phase === 'cancelled' ? (
        <>
          <Banner tone="info" title={lastSource === 'library' ? 'No image was chosen' : 'No photo was taken'} message="Nothing was saved." />
          {retakeButtons}
          {backHome}
        </>
      ) : null}

      {state.phase === 'denied' ? (
        <>
          <Banner
            tone="warning"
            title="Camera permission is off"
            message="LUMA needs the camera to photograph pages. You can also choose an image that is already on your phone."
          />
          {state.canAskAgain ? (
            <Button size="large" icon="camera" label="Allow camera and try again" onPress={() => begin('camera')} />
          ) : (
            <Button size="large" icon="info" label="Open phone settings" hint="Turn on Camera for LUMA, then come back" onPress={() => Linking.openSettings()} />
          )}
          <Button variant="secondary" icon="image" label="Choose an image instead" onPress={() => begin('library')} />
        </>
      ) : null}

      {state.phase === 'error' ? (
        <>
          <Banner tone="error" title={engine === 'online' ? 'Ask LUMA could not read it' : 'The scan did not work'} message={state.message} />
          {hasPhoto && state.retryable ? <Button size="large" icon="refresh" label="Try again" onPress={() => void read(engine)} /> : null}
          {!hasPhoto ? <Button size="large" icon="refresh" label="Try again" onPress={() => begin(lastSource === 'pending' ? 'camera' : lastSource)} /> : null}
          {hasPhoto ? retakeButtons : null}
          {askLumaToRead}
          {backHome}
        </>
      ) : null}

      {state.phase === 'unavailable' ? (
        <Banner
          tone="warning"
          title="Scanning needs the LUMA app"
          message="Text recognition runs inside the LUMA Android app (APK or development build). It is not included in Expo Go."
          action={{ label: 'Back to home', onPress: () => router.replace('/') }}
        />
      ) : null}
    </Screen>
  );
}
