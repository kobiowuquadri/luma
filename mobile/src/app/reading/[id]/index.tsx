import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, TextInput, View, type ListViewToken } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { ApiError } from '@/ask/api';
import { useOnline } from '@/ask/OnlineProvider';
import { deleteReading, getReading, markOpened, renameReading, savePosition, type Reading } from '@/db/readings';
import { announce } from '@/lib/a11y';
import { formatWhen } from '@/lib/format';
import { newRequestId } from '@/lib/ids';
import { adviseCapture, type AdviceReason } from '@/ocr/advice';
import { isOnlineDocument, lineMap, paragraphIndexOfLine, paragraphSpeech, paragraphText, type DocParagraph } from '@/ocr/layout';
import { rereadOnline } from '@/ocr/scan';
import { ProfileEditor } from '@/profile/ProfileEditor';
import { ParagraphView } from '@/reader/ParagraphView';
import { Toolbar, ToolbarButton } from '@/reader/ToolbarButton';
import { useReadAloud } from '@/reader/useReadAloud';
import { useTheme } from '@/theme/ThemeProvider';
import { AppText, fontStyle } from '@/ui/AppText';
import { Button, IconButton } from '@/ui/Button';
import { Banner, Card } from '@/ui/parts';
import { Screen } from '@/ui/Screen';
import { Sheet } from '@/ui/Sheet';
import { languageLabel, toLanguageCode } from '@/voice/languages';

const VIEWABILITY = { itemVisiblePercentThreshold: 20 };

const ADVICE_REASONS: AdviceReason[] = ['dark', 'glare', 'blurry', 'noText', 'lowConfidence'];

export default function ReaderScreen() {
  const params = useLocalSearchParams<{ id: string; line?: string; fresh?: string; advice?: string }>();
  const id = params.id;
  const db = useSQLiteContext();
  const router = useRouter();
  const t = useTheme();
  const online = useOnline();
  const [reading, setReading] = useState<Reading | null | undefined>(undefined);
  const [selected, setSelected] = useState<number | null>(null);
  const [highlight, setHighlight] = useState<string | null>(params.line ?? null);
  const [sheet, setSheet] = useState<'display' | 'more' | 'rename' | 'delete' | 'reread' | null>(null);
  const [reread, setReread] = useState<{ busy: boolean; error: string | null; requestId: string }>({ busy: false, error: null, requestId: newRequestId() });
  const [showSaved, setShowSaved] = useState(params.fresh === '1');
  const [showAdvice, setShowAdvice] = useState(!!params.advice);
  const [titleDraft, setTitleDraft] = useState('');
  const listRef = useRef<FlatList<DocParagraph>>(null);
  const topIndex = useRef(0);

  useEffect(() => {
    let alive = true;
    getReading(db, id).then((r) => {
      if (!alive) return;
      setReading(r);
      if (r) {
        markOpened(db, id).catch(() => {});
        topIndex.current = r.positionParagraph;
      }
    });
    return () => {
      alive = false;
    };
  }, [db, id]);

  const doc = reading?.doc ?? null;
  const lines = useMemo(() => (doc ? lineMap(doc) : new Map()), [doc]);
  const texts = useMemo(() => (doc ? doc.paragraphs.map((p) => paragraphText(doc, p, lines)) : []), [doc, lines]);
  const speeches = useMemo(() => (doc ? doc.paragraphs.map((p) => paragraphSpeech(doc, p, lines)) : []), [doc, lines]);
  const docLanguage = toLanguageCode(doc?.language) ?? 'en';
  const caps = online.caps;
  const ra = useReadAloud(id, doc, docLanguage, t.profile.speechRate, caps?.limits.maxSpeechChars ?? 1400);

  const scrollTo = useCallback((index: number, animated: boolean) => {
    if (index < 0) return;
    try {
      listRef.current?.scrollToIndex({ index, animated, viewPosition: 0.1 });
    } catch {
      // Handled by onScrollToIndexFailed.
    }
  }, []);

  // Return to where the student stopped last time, or to a cited line.
  useEffect(() => {
    if (!doc) return;
    const target = params.line ? paragraphIndexOfLine(doc, params.line) : topIndex.current;
    if (params.line) {
      setHighlight(params.line);
      announce(`Showing line ${params.line.slice(1)} from LUMA's answer.`);
    }
    if (target > 0) {
      const timer = setTimeout(() => scrollTo(target, false), 250);
      return () => clearTimeout(timer);
    }
  }, [doc, params.line, scrollTo]);

  // Changing display settings must not lose the student's place.
  useEffect(() => {
    const timer = setTimeout(() => scrollTo(topIndex.current, false), 80);
    return () => clearTimeout(timer);
  }, [t.reader.fontSize, t.reader.lineHeight, t.reader.letterSpacing, t.reader.weight, scrollTo]);

  // Follow the paragraph being read aloud.
  useEffect(() => {
    if (ra.state.status === 'speaking' && ra.state.index != null) scrollTo(ra.state.index, !t.reduceMotion);
  }, [ra.state.status, ra.state.index, scrollTo, t.reduceMotion]);

  const stopReading = ra.stop;
  useFocusEffect(
    useCallback(
      () => () => {
        stopReading();
        savePosition(db, id, topIndex.current).catch(() => {});
      },
      [db, id, stopReading],
    ),
  );

  const onViewable = useCallback(({ viewableItems }: { viewableItems: ListViewToken[] }) => {
    const first = viewableItems.find((v) => v.index != null);
    if (first?.index != null) topIndex.current = first.index;
  }, []);

  if (reading === undefined) return <Screen title="Opening…">{null}</Screen>;
  if (reading === null || !doc) {
    return (
      <Screen title="Reading not found">
        <Banner tone="info" title="This reading is no longer on this phone" message="It may have been deleted." action={{ label: 'Back to home', onPress: () => router.replace('/') }} />
      </Screen>
    );
  }

  const ask = (mode: 'question' | 'explain', paragraphIndex?: number | null) => {
    ra.stop();
    const focus = paragraphIndex != null ? doc.paragraphs[paragraphIndex]?.lineIds.join(',') : undefined;
    router.push({ pathname: '/reading/[id]/ask', params: { id, mode, ...(focus ? { focus } : {}) } });
  };
  const openPhoto = (lineId?: string) => {
    ra.stop();
    router.push({ pathname: '/reading/[id]/photo', params: { id, ...(lineId ? { line: lineId } : {}) } });
  };
  const speaking = ra.state.status !== 'idle';
  const advice = showAdvice && params.advice && ADVICE_REASONS.includes(params.advice as AdviceReason) ? adviseCapture(doc.quality, doc.stats, reading.kind) : null;
  const onlineSpeech = caps?.languages.find((l) => l.code === docLanguage)?.speech.available === true && online.connected;
  const needs = ra.state.needsChoice;
  const readOnline = isOnlineDocument(doc);
  // Offline text that came out poorly is often handwriting or maths.
  const weak = doc.stats.wordCount > 0 && (doc.stats.uncertainCount / doc.stats.wordCount > 0.25 || (doc.stats.meanConfidence ?? 1) < 0.62);
  const canReread = !readOnline && online.pageReading.available && !!reading.imageUri;

  const doReread = async () => {
    ra.stop();
    setReread((r) => ({ ...r, busy: true, error: null }));
    announce('Sending the photo to Ask LUMA to read. This can take up to a minute.');
    try {
      const res = await rereadOnline(db, reading, reread.requestId);
      const fresh = await getReading(db, id);
      setReading(fresh);
      topIndex.current = 0;
      setSelected(null);
      setHighlight(null);
      setShowAdvice(false);
      setSheet(null);
      setReread({ busy: false, error: null, requestId: newRequestId() });
      announce(`Ask LUMA read the page. ${res.lineCount} lines.`);
    } catch (e) {
      const message = e instanceof Error && e.message ? e.message : 'LUMA could not read the photo. Try again.';
      const keepKey = e instanceof ApiError ? e.retryable && e.code !== 'idempotency_conflict' : true;
      setReread((r) => ({ busy: false, error: message, requestId: keepKey ? r.requestId : newRequestId() }));
      announce(message);
    }
  };

  const header = (
    <View style={{ gap: t.space(3), paddingBottom: t.space(2) }}>
      <AppText variant="small" tone="muted">
        {reading.kind === 'board' ? 'Board' : 'Page'} · {doc.stats.lineCount} lines · {readOnline ? 'Read by Ask LUMA' : 'Read on this phone'} · {formatWhen(reading.createdAt)}
      </AppText>
      {showSaved ? (
        <Banner
          tone="success"
          title="Saved to your readings"
          message={`Saved on this phone as “${reading.title}”.`}
          action={{ label: 'Rename', icon: 'pencil', onPress: () => { setTitleDraft(reading.title); setSheet('rename'); } }}
          secondaryAction={{ label: 'OK', onPress: () => setShowSaved(false) }}
        />
      ) : null}
      {advice ? (
        <Banner
          tone="warning"
          title={advice.title}
          message={advice.instruction}
          action={{ label: 'Retake photo', icon: 'camera', onPress: () => router.replace({ pathname: '/scan', params: { source: 'camera', kind: reading.kind } }) }}
          secondaryAction={{ label: 'Keep this scan', onPress: () => setShowAdvice(false) }}
        />
      ) : null}
      {canReread && weak ? (
        <Card tone="soft">
          <AppText weight="bold">Handwriting or maths?</AppText>
          <AppText>Many words were hard to read on this phone. You are online, so Ask LUMA can try to read the photo. It is better at handwriting, equations and diagrams.</AppText>
          <Button icon="math" label="Ask LUMA to read it" onPress={() => setSheet('reread')} />
        </Card>
      ) : null}
      {!advice && t.profile.markUncertainWords && doc.stats.uncertainCount > 0 ? (
        <Banner
          tone="info"
          title={`${doc.stats.uncertainCount} word${doc.stats.uncertainCount === 1 ? ' is' : 's are'} marked as uncertain`}
          message="They are underlined. Compare them with the photo before you rely on them."
          action={{ label: 'Open the photo', icon: 'photo', onPress: () => openPhoto() }}
        />
      ) : null}
      {highlight ? (
        <Banner
          tone="info"
          title={`Line ${highlight.slice(1)} is highlighted`}
          message={lines.get(highlight)?.text}
          action={{ label: 'Show on photo', icon: 'photo', onPress: () => openPhoto(highlight) }}
          secondaryAction={{ label: 'Clear highlight', onPress: () => setHighlight(null) }}
        />
      ) : null}
      {needs ? (
        <Banner
          tone="warning"
          title={`No offline voice for ${languageLabel(needs.language)} on this phone`}
          message={
            onlineSpeech || needs.voice.network
              ? 'Reading this page aloud needs the internet. Choose a voice below.'
              : online.connected
                ? 'There is no voice for this language on the phone or on the LUMA server yet. You can add a voice in Android Settings, under Text-to-speech.'
                : 'Connect to the internet to use an online voice, or add a voice in Android Settings, under Text-to-speech.'
          }
          action={onlineSpeech ? { label: "Use LUMA's online voice", icon: 'speaker', onPress: () => ra.startWith(ra.state.index ?? topIndex.current, 'online') } : needs.voice.network && online.connected ? { label: "Use the phone's online voice", icon: 'speaker', onPress: () => ra.startWith(ra.state.index ?? topIndex.current, 'network-device') } : undefined}
          secondaryAction={{ label: 'Cancel', onPress: ra.dismissChoice }}
        />
      ) : null}
      {ra.state.error ? <Banner tone="error" title="Reading aloud stopped" message={ra.state.error} secondaryAction={{ label: 'OK', onPress: ra.dismissChoice }} /> : null}
    </View>
  );

  return (
    <Screen
      title={reading.title}
      kicker={reading.kind === 'board' ? 'Board' : 'Reading'}
      compactTitle
      scroll={false}
      actions={
        <>
          <IconButton icon="photo" label="Original photo" hint="Opens the photo so you can zoom in" onPress={() => openPhoto()} />
          <IconButton icon="more" label="More options" hint="Rename or delete this reading" onPress={() => setSheet('more')} />
        </>
      }
      footer={
        <Toolbar>
          <ToolbarButton
            icon={speaking ? 'stop' : 'speaker'}
            label={speaking ? 'Stop' : 'Listen'}
            a11yLabel={speaking ? 'Stop reading' : 'Read aloud'}
            active={speaking}
            hint={speaking ? undefined : 'Reads the page aloud from the top of the screen'}
            onPress={() => (speaking ? ra.stop() : ra.start(selected ?? topIndex.current))}
          />
          <ToolbarButton icon="question" label="Ask" a11yLabel="Ask LUMA about this page" onPress={() => ask('question')} />
          <ToolbarButton icon="explain" label="Explain" a11yLabel="Explain in my language" hint={selected != null ? 'Explains the paragraph you chose' : 'Explains the whole page'} onPress={() => ask('explain', selected)} />
          <ToolbarButton icon="textSize" label="Display" a11yLabel="Display settings" hint="Text size, spacing and colours" onPress={() => setSheet('display')} />
        </Toolbar>
      }
    >
      <FlatList
        ref={listRef}
        data={doc.paragraphs}
        keyExtractor={(p) => p.id}
        ListHeaderComponent={header}
        contentContainerStyle={{ padding: t.space(4), paddingBottom: t.space(12), gap: t.space(4) }}
        onViewableItemsChanged={onViewable}
        viewabilityConfig={VIEWABILITY}
        onScrollToIndexFailed={(info) => {
          listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
          setTimeout(() => listRef.current?.scrollToIndex({ index: info.index, animated: false, viewPosition: 0.1 }), 150);
        }}
        extraData={[highlight, selected, ra.state.index, t.reader, t.palette, t.profile.markUncertainWords]}
        renderItem={({ item, index }) => (
          <View style={{ gap: t.space(2) }}>
            <ParagraphView
              paragraph={item}
              lines={lines}
              text={texts[index]}
              speech={speeches[index]}
              highlightLineId={highlight}
              selected={selected === index}
              speaking={ra.state.index === index && speaking}
              onPress={() => setSelected(selected === index ? null : index)}
              onAction={(a) => (a === 'read' ? ra.start(index) : a === 'explain' ? ask('explain', index) : openPhoto(item.lineIds[0]))}
            />
            {selected === index ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.space(2), paddingLeft: t.space(4) }}>
                <Button icon="speaker" label="Read from here" variant="secondary" onPress={() => ra.start(index)} style={{ flexGrow: 1 }} />
                <Button icon="explain" label="Explain this" variant="secondary" onPress={() => ask('explain', index)} style={{ flexGrow: 1 }} />
                <Button icon="photo" label="Show on photo" variant="secondary" onPress={() => openPhoto(item.lineIds[0])} style={{ flexGrow: 1 }} />
                <Button icon="close" label="Close" variant="quiet" onPress={() => setSelected(null)} style={{ flexGrow: 1 }} />
              </View>
            ) : null}
          </View>
        )}
      />

      <Sheet visible={sheet === 'display'} title="Display" onClose={() => setSheet(null)}>
        <AppText tone="muted">Changes apply straight away. You stay on the same paragraph.</AppText>
        <ProfileEditor compact />
      </Sheet>

      <Sheet visible={sheet === 'more'} title="This reading" onClose={() => setSheet(null)}>
        <Button icon="pencil" variant="secondary" label="Rename" onPress={() => { setTitleDraft(reading.title); setSheet('rename'); }} />
        <Button icon="photo" variant="secondary" label="Original photo" onPress={() => { setSheet(null); openPhoto(); }} />
        {canReread ? <Button icon="math" variant="secondary" label="Ask LUMA to read the photo" hint="Better for handwriting and maths. Uses the internet." onPress={() => setSheet('reread')} /> : null}
        <Button icon="trash" variant="danger" label="Delete this reading" onPress={() => setSheet('delete')} />
      </Sheet>

      <Sheet visible={sheet === 'reread'} title="Ask LUMA to read this photo?" onClose={() => (reread.busy ? undefined : setSheet(null))}>
        <AppText>Your phone read this page without internet. Ask LUMA can read it again from the photo. It is better at handwriting, equations and diagrams, and reads maths aloud in words.</AppText>
        <AppText>This sends the photo to the LUMA server, which asks OpenAI to read the writing. The LUMA server does not save the photo.</AppText>
        <AppText>The new text replaces the text you have now. Answers and audio saved for this page are removed, because they no longer match.</AppText>
        {reread.error ? <Banner tone="error" title="Not read yet" message={reread.error} /> : null}
        {reread.busy ? (
          <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: t.space(2) }}>
            <ActivityIndicator color={t.palette.accent} />
            <AppText tone="muted">Ask LUMA is reading the writing. This can take up to a minute.</AppText>
          </View>
        ) : null}
        <Button icon="math" label={reread.error ? 'Try again' : 'Ask LUMA to read it'} busy={reread.busy} disabled={!online.connected} onPress={doReread} />
        {!online.connected ? <AppText tone="muted">You are offline. Connect to the internet first.</AppText> : null}
        <Button variant="secondary" label="Cancel" disabled={reread.busy} onPress={() => setSheet(null)} />
      </Sheet>

      <Sheet visible={sheet === 'rename'} title="Rename reading" onClose={() => setSheet(null)}>
        <AppText weight="semibold" nativeID="renameLabel">
          Name
        </AppText>
        <TextInput
          value={titleDraft}
          onChangeText={setTitleDraft}
          accessibilityLabel="Reading name"
          accessibilityLabelledBy="renameLabel"
          autoFocus
          maxLength={120}
          returnKeyType="done"
          style={[
            {
              minHeight: 56,
              borderWidth: 2,
              borderColor: t.palette.border,
              borderRadius: t.radius,
              paddingHorizontal: t.space(3),
              color: t.palette.text,
              backgroundColor: t.palette.background,
              fontSize: t.size.body,
            },
            fontStyle(titleDraft, 'regular'),
          ]}
        />
        <Button
          icon="check"
          label="Save name"
          onPress={async () => {
            await renameReading(db, id, titleDraft);
            setReading({ ...reading, title: titleDraft.trim() || reading.title });
            setShowSaved(false);
            setSheet(null);
            announce('Name saved.');
          }}
        />
      </Sheet>

      <Sheet visible={sheet === 'delete'} title="Delete this reading?" onClose={() => setSheet(null)}>
        <AppText>This removes the text, the photo, saved answers and saved audio from this phone. It cannot be undone.</AppText>
        <Button
          icon="trash"
          variant="danger"
          label="Delete reading"
          onPress={async () => {
            ra.stop();
            await deleteReading(db, id);
            setSheet(null);
            announce('Reading deleted.');
            router.replace('/');
          }}
        />
        <Button variant="secondary" label="Keep it" onPress={() => setSheet(null)} />
      </Sheet>
    </Screen>
  );
}
