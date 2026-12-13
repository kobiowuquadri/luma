import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, ScrollView, TextInput, View, type ScrollViewInstance, type ViewInstance } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import * as Speech from 'expo-speech';
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import { useSQLiteContext } from 'expo-sqlite';
import { ApiError, ask, onlineConfigured, reasonText, synthesizeTo, transcribe } from '@/ask/api';
import { useOnline } from '@/ask/OnlineProvider';
import { PreviewBanner } from '@/ask/PreviewBanner';
import { selectLines } from '@/ask/selectLines';
import { useQuestionRecorder } from '@/ask/useQuestionRecorder';
import { clearDraft, getDraft, insertMessage, listMessages, saveDraft, setMessageAudio, type Message } from '@/db/messages';
import { getReading, type Reading } from '@/db/readings';
import { announce, focusElement } from '@/lib/a11y';
import { deleteCacheFile, fileExists, readingFile } from '@/lib/files';
import { formatDuration } from '@/lib/format';
import { newId, newRequestId } from '@/lib/ids';
import { lineMap } from '@/ocr/layout';
import type { LanguageCode } from '@/profile/profile';
import { useTheme } from '@/theme/ThemeProvider';
import { AppText, fontStyle } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Banner, Card, ChoiceGroup } from '@/ui/parts';
import { Screen } from '@/ui/Screen';
import { Sheet } from '@/ui/Sheet';
import { chooseVoice } from '@/voice/deviceVoices';
import { playGuidance } from '@/voice/guidance';
import { LANGUAGES, languageInfo } from '@/voice/languages';

const DEFAULT_LIMITS = { maxDocumentChars: 16000, maxLineChars: 600, maxLines: 400, maxHistoryTurns: 6, maxRecordingSeconds: 60, maxQuestionChars: 600 };

type Phase = 'idle' | 'recording' | 'recorded' | 'transcribing' | 'asking';

/** One-tap questions, so a student does not have to type to get started. */
const SUGGESTIONS = ['What is this page about?', 'Summarise the main points', 'Explain the hard words', 'What do I need to do?'];
const MATH_SUGGESTION = 'Explain the steps in the maths';

type AudioState = { id: string; state: 'loading' | 'playing'; via: 'file' | 'phone' } | null;

export default function AskScreen() {
  const params = useLocalSearchParams<{ id: string; mode?: string; focus?: string }>();
  const id = params.id;
  const mode: 'question' | 'explain' = params.mode === 'explain' ? 'explain' : 'question';
  const focusIds = useMemo(() => (params.focus ? params.focus.split(',').filter((x) => /^L\d+$/.test(x)) : []), [params.focus]);
  const db = useSQLiteContext();
  const router = useRouter();
  const t = useTheme();
  const online = useOnline();
  const lang = t.profile.language;
  const recorder = useQuestionRecorder();

  const [reading, setReading] = useState<Reading | null | undefined>(undefined);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [requestId, setRequestId] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [slow, setSlow] = useState(false);
  const [recording, setRecording] = useState<{ uri: string; durationMs: number; requestId: string } | null>(null);
  const [error, setError] = useState<{ message: string; retry?: 'ask' | 'transcribe'; settings?: boolean } | null>(null);
  const [checkTranscript, setCheckTranscript] = useState(false);
  const [sheet, setSheet] = useState<'language' | 'privacy' | null>(null);
  const [audio, setAudio] = useState<AudioState>(null);
  const [audioError, setAudioError] = useState<{ id: string; message: string } | null>(null);
  const player = useRef<AudioPlayer | null>(null);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const answerRef = useRef<ViewInstance>(null);
  const lastQuestion = useRef('');

  const limits = { ...DEFAULT_LIMITS, ...(online.caps?.limits ?? {}) };
  // Capabilities may be cached from the last check. A feature is blocked only
  // when the server said so; otherwise the request itself reports problems,
  // which also wakes a sleeping server.
  const langCaps = online.caps?.languages.find((l) => l.code === lang);
  const answersBlocked = langCaps ? !langCaps.answers.available : false;
  const transcriptionBlocked = langCaps ? !langCaps.transcription.available : false;
  const speechOk = (code: LanguageCode) => online.caps?.languages.find((l) => l.code === code)?.speech.available === true;
  const L = languageInfo(lang);

  const reload = useCallback(() => listMessages(db, id).then(setMessages), [db, id]);

  useEffect(() => {
    getReading(db, id).then(setReading);
    reload();
    getDraft(db, id).then((d) => {
      if (d && d.mode === mode) {
        setDraft(d.text);
        setRequestId(d.requestId);
      }
    });
  }, [db, id, mode, reload]);

  const stopAudio = useCallback(() => {
    Speech.stop().catch(() => {});
    if (player.current) {
      try {
        player.current.pause();
        player.current.remove();
      } catch {
        // Already released.
      }
      player.current = null;
    }
    setAudio((a) => (a?.state === 'playing' ? null : a));
  }, []);

  useFocusEffect(useCallback(() => () => stopAudio(), [stopAudio]));

  // A sleeping server can take a minute: say so instead of looking stuck.
  useEffect(() => {
    if (phase !== 'asking' && phase !== 'transcribing') {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), 12000);
    return () => clearTimeout(timer);
  }, [phase]);

  // Stop recording automatically at the server's limit.
  const autoStopped = useRef(false);
  const overLimit = phase === 'recording' && recorder.durationMs >= limits.maxRecordingSeconds * 1000;
  useEffect(() => {
    if (!overLimit) {
      autoStopped.current = false;
      return;
    }
    if (autoStopped.current) return;
    autoStopped.current = true;
    announce('Time limit reached. Recording stopped.');
    void finishRecording();
  }, [overLimit]);

  const doc = reading?.doc;
  const lines = useMemo(() => (doc ? lineMap(doc) : new Map()), [doc]);
  const hasMath = useMemo(() => !!doc?.paragraphs.some((p) => p.kind === 'math'), [doc]);

  const updateDraft = (text: string) => {
    setDraft(text);
    setRequestId(null); // a changed question is a new request
    saveDraft(db, id, { text, mode, requestId: null }).catch(() => {});
  };

  const scrollToEnd = () => setTimeout(() => scrollRef.current?.scrollToEnd({ animated: !t.reduceMotion }), 120);

  const send = async (override?: string) => {
    if (!doc) return;
    const text = override ?? draft;
    const question = text.trim();
    if (mode === 'question' && !question) return;
    stopAudio();
    const sameAsDraft = override == null || override === draft;
    const rid = sameAsDraft && requestId ? requestId : newRequestId();
    if (override != null) setDraft(override);
    setRequestId(rid);
    lastQuestion.current = text;
    await saveDraft(db, id, { text, mode, requestId: rid });
    setPhase('asking');
    setError(null);
    scrollToEnd();
    announce(mode === 'explain' ? 'Asking LUMA to explain.' : 'Sending your question.');
    const picked = selectLines(
      doc.lines.map((l) => ({ id: l.id, text: l.text })),
      question,
      { maxChars: limits.maxDocumentChars - 400, maxLineChars: limits.maxLineChars, maxLines: limits.maxLines, focusIds },
    );
    const history = messages.slice(-limits.maxHistoryTurns).map((m) => ({ role: m.role, text: m.text }));
    try {
      const res = await ask(
        { mode, language: lang, question, lines: picked, focusLineIds: mode === 'explain' ? focusIds : undefined, history },
        rid,
      );
      const userText = mode === 'explain' ? `Explain ${focusIds.length ? `lines ${focusIds[0].slice(1)} to ${focusIds[focusIds.length - 1].slice(1)}` : 'this page'} in ${L.nativeName}.${question ? ' ' + question : ''}` : question;
      await insertMessage(db, { id: newId(), readingId: id, role: 'user', mode, language: lang, text: userText, focusLineIds: focusIds, requestId: rid });
      await insertMessage(db, {
        id: newId(),
        readingId: id,
        role: 'assistant',
        mode,
        language: res.language,
        text: res.answer,
        answerFound: res.answerFound,
        sourceLineIds: res.sourceLineIds,
        requestId: rid,
      });
      await clearDraft(db, id);
      setDraft('');
      setRequestId(null);
      setCheckTranscript(false);
      await reload();
      setPhase('idle');
      if (online.status !== 'ready') online.refresh();
      announce('Answer ready.');
      playGuidance(lang, 'answer_ready', t.profile.spokenGuidance);
      scrollToEnd();
      focusElement(answerRef, 600);
    } catch (e) {
      setPhase('idle');
      if (e instanceof ApiError && e.code === 'idempotency_conflict') {
        // The question changed since the first attempt: send it as a new request.
        setRequestId(null);
        setError({ message: 'Your question changed since the last try. Send it again.', retry: 'ask' });
        return;
      }
      const message = e instanceof ApiError ? e.message : 'Something went wrong. Try again.';
      setError({ message, retry: e instanceof ApiError && e.retryable ? 'ask' : undefined });
      announce(message);
    }
  };

  const startRecording = async () => {
    stopAudio();
    setError(null);
    const r = await recorder.start();
    if (r === 'denied') {
      setError({ message: 'Microphone permission is off. You can type your question instead, or allow the microphone in phone settings.', settings: true });
      return;
    }
    if (r === 'error') {
      setError({ message: 'The microphone could not start. You can type your question instead.' });
      return;
    }
    setPhase('recording');
    announce('Recording. Tap Stop when you finish.');
  };

  async function finishRecording() {
    const r = await recorder.stop();
    if (!r.uri) {
      setPhase('idle');
      setError({ message: 'Nothing was recorded. Try again, or type your question.' });
      return;
    }
    setRecording({ uri: r.uri, durationMs: r.durationMs, requestId: newRequestId() });
    setPhase('recorded');
    announce('Recording stopped. Send it to turn your words into text, or record again.');
  }

  const discardRecording = () => {
    deleteCacheFile(recording?.uri);
    setRecording(null);
    setPhase('idle');
    announce('Recording deleted.');
  };

  const sendRecording = async () => {
    if (!recording) return;
    setPhase('transcribing');
    setError(null);
    announce('Turning your recording into text.');
    try {
      const r = await transcribe(recording.uri, lang, recording.requestId);
      if (r.empty || !r.transcript) {
        setPhase('recorded');
        setError({ message: "LUMA didn't hear any words. Record again a little closer to the phone, or type your question." });
        return;
      }
      deleteCacheFile(recording.uri); // the recording is not kept after transcription
      setRecording(null);
      updateDraft(r.transcript);
      setCheckTranscript(true);
      setPhase('idle');
      announce(`Your words are in the question box: ${r.transcript}. Check them, then send.`);
    } catch (e) {
      setPhase('recorded');
      const message = e instanceof ApiError ? e.message : 'Transcription failed. Try again.';
      setError({ message, retry: e instanceof ApiError && e.retryable ? 'transcribe' : undefined });
      announce(message);
    }
  };

  /** Speak an answer with the phone's own voice (works offline when installed). */
  const speakWithPhone = async (m: Message): Promise<boolean> => {
    const v = await chooseVoice(m.language);
    const voice = v.offline ?? (online.connected ? v.network : null);
    if (!voice) return false;
    setAudio({ id: m.id, state: 'playing', via: 'phone' });
    Speech.speak(m.text, {
      voice: voice.name,
      rate: t.profile.speechRate,
      onDone: () => setAudio((a) => (a?.id === m.id ? null : a)),
      onStopped: () => setAudio((a) => (a?.id === m.id ? null : a)),
      onError: () => setAudio((a) => (a?.id === m.id ? null : a)),
    });
    return true;
  };

  const playAnswer = async (m: Message) => {
    if (audio?.id === m.id && audio.state === 'playing') {
      stopAudio();
      setAudio(null);
      return;
    }
    stopAudio();
    setAudioError(null);
    let uri = m.audioUri && fileExists(m.audioUri) ? m.audioUri : null;
    if (!uri) {
      // LUMA's Nigerian voices first; they are saved so they replay offline.
      if (online.connected && speechOk(m.language)) {
        setAudio({ id: m.id, state: 'loading', via: 'file' });
        announce('Preparing the spoken answer.');
        try {
          const rel = `audio/${m.id}.mp3`;
          const file = await synthesizeTo(m.text, m.language, `speech-${m.id}`, readingFile(id, rel));
          await setMessageAudio(db, m.id, rel);
          uri = file.uri;
          reload();
        } catch (e) {
          setAudio(null);
          if (await speakWithPhone(m)) return;
          setAudioError({ id: m.id, message: `${e instanceof ApiError ? e.message : 'The spoken answer could not be made.'} The written answer is still here.` });
          return;
        }
      } else {
        if (await speakWithPhone(m)) return;
        const reason = online.caps?.languages.find((l) => l.code === m.language)?.speech.reason;
        setAudioError({
          id: m.id,
          message: !online.connected
            ? `This phone has no offline voice for ${languageInfo(m.language).nativeName}. Connect to the internet to hear LUMA's voice. The written answer is still here.`
            : `${reasonText(reason, 'Spoken answers')} No other language was used. The written answer is still here.`,
        });
        return;
      }
    }
    await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false }).catch(() => {});
    const pl = createAudioPlayer(uri);
    player.current = pl;
    // A method call: the property is read-only on Android at runtime.
    pl.setPlaybackRate(t.profile.speechRate);
    pl.addListener('playbackStatusUpdate', (s) => {
      if (s.didJustFinish && player.current === pl) {
        stopAudio();
        setAudio(null);
      }
    });
    pl.play();
    setAudio({ id: m.id, state: 'playing', via: 'file' });
  };

  const openLine = (lineId: string) => {
    stopAudio();
    router.dismissTo({ pathname: '/reading/[id]', params: { id, line: lineId } });
  };

  if (reading === undefined) return <Screen title="Ask LUMA">{null}</Screen>;
  if (!reading || !doc) {
    return (
      <Screen title="Ask LUMA">
        <Banner tone="info" title="This reading is no longer on this phone" action={{ label: 'Back to home', onPress: () => router.replace('/') }} />
      </Screen>
    );
  }

  const busy = phase === 'asking' || phase === 'transcribing';
  const canAsk = onlineConfigured && online.connected && !answersBlocked;
  const canSend = canAsk && !busy && phase !== 'recording' && (mode === 'explain' || draft.trim().length > 0);
  const canRecord = mode === 'question' && onlineConfigured && online.connected && !transcriptionBlocked && !busy;
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant')?.id;
  const suggestions = hasMath ? [MATH_SUGGESTION, ...SUGGESTIONS] : SUGGESTIONS;
  const inputStyle = [
    {
      minHeight: 56,
      maxHeight: Math.round(t.size.body * 1.4 * 4 + t.space(5)),
      borderWidth: 2,
      borderColor: t.palette.border,
      borderRadius: t.radius,
      paddingHorizontal: t.space(3),
      paddingVertical: t.space(2.5),
      color: t.palette.text,
      backgroundColor: t.palette.background,
      fontSize: t.size.body,
      lineHeight: Math.round(t.size.body * 1.4),
      textAlignVertical: 'top' as const,
    },
    fontStyle(draft, 'regular'),
  ];

  const status = !onlineConfigured ? (
    <Banner tone="info" title="Ask LUMA is not set up in this version" message="Reading, saving and reading aloud still work. Ask your LUMA team for a build with online features." />
  ) : !online.connected ? (
    <Banner tone="offline" title="You are offline" message="Reading works offline. Asking needs the internet. Your question stays here until you connect." />
  ) : answersBlocked ? (
    <Banner tone="warning" title="Answers are not available right now" message={reasonText(langCaps?.answers.reason, 'Ask LUMA')} action={{ label: 'Check again', icon: 'refresh', onPress: online.refresh }} />
  ) : online.status === 'checking' && !online.caps ? (
    <AppText tone="muted">Connecting to LUMA… The first question of the day can take up to a minute.</AppText>
  ) : null;

  const composer =
    phase === 'recording' ? (
      <View accessibilityLiveRegion="polite" style={{ gap: t.space(2) }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.space(2) }}>
          <View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: t.palette.danger }} />
          <AppText weight="bold">
            Recording {formatDuration(recorder.durationMs)} of {formatDuration(limits.maxRecordingSeconds * 1000)}
          </AppText>
        </View>
        <Button size="large" icon="stop" label="Stop recording" variant="danger" onPress={finishRecording} />
      </View>
    ) : phase === 'recorded' || (phase === 'transcribing' && recording) ? (
      <View style={{ gap: t.space(2) }}>
        <AppText weight="semibold">Your recording ({formatDuration(recording?.durationMs ?? 0)})</AppText>
        <Button size="large" icon="send" label="Turn it into text" busy={phase === 'transcribing'} disabled={!online.connected} onPress={sendRecording} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.space(2) }}>
          <Button icon="mic" variant="secondary" label="Record again" disabled={phase === 'transcribing'} onPress={() => { deleteCacheFile(recording?.uri); setRecording(null); void startRecording(); }} style={{ flexGrow: 1 }} />
          <Button icon="trash" variant="secondary" label="Delete" disabled={phase === 'transcribing'} onPress={discardRecording} style={{ flexGrow: 1 }} />
        </View>
      </View>
    ) : (
      <View style={{ gap: t.space(2) }}>
        {checkTranscript ? (
          <AppText variant="small" weight="semibold">
            Check the words, especially names. Then send.
          </AppText>
        ) : null}
        <TextInput
          value={draft}
          onChangeText={updateDraft}
          multiline
          editable={!busy}
          maxLength={limits.maxQuestionChars}
          accessibilityLabel={mode === 'explain' ? 'Anything to add, optional' : 'Your question'}
          placeholder={mode === 'explain' ? 'Anything to add? For example: use simple words' : 'Type your question'}
          placeholderTextColor={t.palette.textMuted}
          style={inputStyle}
        />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.space(2) }}>
          {mode === 'question' ? (
            <Button
              icon="mic"
              variant="secondary"
              label="Speak"
              accessibilityLabel="Speak your question"
              hint={canRecord ? 'Records your question so LUMA can type it out' : undefined}
              disabled={!canRecord}
              onPress={startRecording}
              style={{ flexGrow: 1 }}
            />
          ) : null}
          <Button
            size="large"
            icon={mode === 'explain' ? 'explain' : 'send'}
            label={phase === 'asking' ? 'Waiting…' : mode === 'explain' ? 'Explain' : 'Ask'}
            accessibilityLabel={mode === 'explain' ? `Explain in ${L.nativeName}` : 'Ask LUMA'}
            busy={phase === 'asking'}
            disabled={!canSend}
            onPress={() => void send()}
            style={{ flexGrow: 2 }}
          />
        </View>
      </View>
    );

  return (
    <Screen
      title={mode === 'explain' ? 'Explain' : 'Ask LUMA'}
      kicker={reading.title}
      compactTitle
      scroll={false}
      actions={
        <Button
          variant="quiet"
          icon="globe"
          label={L.nativeName}
          accessibilityLabel={`Answer language: ${L.nativeName}. Change`}
          onPress={() => setSheet('language')}
        />
      }
      footer={composer}
    >
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={{ padding: t.space(4), gap: t.space(4), paddingBottom: t.space(6) }}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => {
          if (busy) scrollRef.current?.scrollToEnd({ animated: false });
        }}
      >
        <PreviewBanner />
        {status}

        {mode === 'explain' ? (
          <Card>
            <AppText weight="bold">{focusIds.length ? 'The passage you chose' : 'The whole page'}</AppText>
            <AppText variant="small" tone="muted">
              LUMA explains it in {L.nativeName}. The original stays here so you can compare.
            </AppText>
            {(focusIds.length ? focusIds : doc.lines.slice(0, 12).map((l) => l.id)).map((lid) => {
              const text = lines.get(lid)?.text ?? '';
              return (
                <AppText key={lid} style={[{ fontSize: t.reader.fontSize * 0.85, lineHeight: Math.round(t.reader.fontSize * 0.85 * t.profile.lineSpacing) }, fontStyle(text, t.reader.weight)]}>
                  {text}
                </AppText>
              );
            })}
            {!focusIds.length && doc.lines.length > 12 ? <AppText variant="small" tone="muted">…and {doc.lines.length - 12} more lines.</AppText> : null}
          </Card>
        ) : null}

        {mode === 'question' && messages.length === 0 ? (
          <View style={{ gap: t.space(3) }}>
            <View style={{ flexDirection: 'row', gap: t.space(3), alignItems: 'center' }}>
              <Icon name="question" size={Math.round(t.size.body * 1.8)} color={t.palette.accent} />
              <View style={{ flex: 1 }}>
                <AppText weight="bold">Ask anything about this page</AppText>
                <AppText tone="muted">LUMA answers in {L.nativeName} and shows the lines it used.</AppText>
              </View>
            </View>
            <AppText weight="semibold">Try one:</AppText>
            <View style={{ gap: t.space(2) }}>
              {suggestions.map((q) => (
                <Pressable
                  key={q}
                  onPress={() => (canSend || (canAsk && !busy) ? void send(q) : updateDraft(q))}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel={q}
                  accessibilityHint={canAsk ? 'Sends this question' : 'Puts this question in the box'}
                  style={({ pressed }) => ({
                    minHeight: 56,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: t.space(2),
                    paddingHorizontal: t.space(3),
                    paddingVertical: t.space(2),
                    borderRadius: t.radius,
                    borderWidth: 2,
                    borderColor: t.palette.border,
                    backgroundColor: pressed ? t.palette.surfaceSunken : t.palette.surface,
                    opacity: busy ? 0.55 : 1,
                  })}
                >
                  <AppText weight="semibold" style={{ flex: 1 }}>
                    {q}
                  </AppText>
                  <Icon name="send" size={Math.round(t.size.body)} color={t.palette.accent} />
                </Pressable>
              ))}
            </View>
          </View>
        ) : null}

        {messages.map((m) =>
          m.role === 'user' ? (
            <View
              key={m.id}
              accessible
              accessibilityLabel={`You asked: ${m.text}`}
              style={{
                alignSelf: 'flex-end',
                maxWidth: '92%',
                gap: 2,
                padding: t.space(3),
                borderRadius: t.radius + 4,
                borderBottomRightRadius: 4,
                backgroundColor: t.palette.accentSoft,
              }}
            >
              <AppText variant="small" weight="semibold">
                You asked
              </AppText>
              <AppText>{m.text}</AppText>
            </View>
          ) : (
            <View
              key={m.id}
              ref={m.id === lastAssistant ? answerRef : undefined}
              style={{ gap: t.space(3), padding: t.space(4), borderRadius: t.radius + 4, borderWidth: 2, borderColor: t.palette.accent, backgroundColor: t.palette.surface }}
            >
              <View accessible style={{ gap: t.space(2) }}>
                <AppText variant="small" weight="bold" tone="accent">
                  LUMA · {languageInfo(m.language).nativeName}
                  {m.answerFound === false ? ' · Not on this page' : ''}
                </AppText>
                <AppText style={[{ fontSize: t.reader.fontSize, lineHeight: t.reader.lineHeight }, fontStyle(m.text, t.reader.weight)]}>{m.text}</AppText>
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.space(2), alignItems: 'center' }}>
                <Button
                  icon={audio?.id === m.id && audio.state === 'playing' ? 'stop' : 'speaker'}
                  label={audio?.id === m.id ? (audio.state === 'loading' ? 'Preparing audio…' : 'Stop') : m.audioUri ? 'Play answer' : 'Hear answer'}
                  busy={audio?.id === m.id && audio.state === 'loading'}
                  active={audio?.id === m.id && audio.state === 'playing'}
                  variant="secondary"
                  onPress={() => playAnswer(m)}
                  style={{ flexGrow: 1 }}
                />
                {m.audioUri ? (
                  <AppText variant="small" tone="muted">
                    Saved. Plays offline.
                  </AppText>
                ) : null}
              </View>
              {audioError?.id === m.id ? <Banner tone="warning" title="Audio not available" message={audioError.message} /> : null}
              {m.sourceLineIds.length > 0 ? (
                <View style={{ gap: t.space(2) }}>
                  <AppText variant="small" weight="semibold">
                    From the page. Tap a line to check it:
                  </AppText>
                  {m.sourceLineIds.map((lid) => (
                    <Pressable
                      key={lid}
                      onPress={() => openLine(lid)}
                      accessibilityRole="link"
                      accessibilityLabel={`Line ${lid.slice(1)}: ${lines.get(lid)?.text ?? ''}`}
                      accessibilityHint="Opens the reading at this line"
                      style={({ pressed }) => ({
                        flexDirection: 'row',
                        gap: t.space(2),
                        minHeight: 52,
                        padding: t.space(2),
                        borderRadius: t.radius,
                        borderWidth: 1,
                        borderColor: t.palette.border,
                        backgroundColor: pressed ? t.palette.surfaceSunken : t.palette.background,
                      })}
                    >
                      <View style={{ width: 5, borderRadius: 3, backgroundColor: t.palette.accent }} />
                      <View style={{ flex: 1 }}>
                        <AppText variant="small" weight="bold" tone="accent">
                          Line {lid.slice(1)}
                        </AppText>
                        <AppText>{lines.get(lid)?.text ?? ''}</AppText>
                      </View>
                    </Pressable>
                  ))}
                </View>
              ) : m.answerFound ? (
                <AppText variant="small" tone="muted">
                  LUMA did not point to a line for this answer. Check it against the page.
                </AppText>
              ) : null}
            </View>
          ),
        )}

        {phase === 'asking' || phase === 'transcribing' ? (
          <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', gap: t.space(3), alignItems: 'center', padding: t.space(3) }}>
            <ActivityIndicator color={t.palette.accent} />
            <View style={{ flex: 1, gap: 2 }}>
              <AppText tone="muted">{phase === 'asking' ? 'LUMA is reading the page and writing an answer…' : 'Turning your recording into text…'}</AppText>
              {slow ? (
                <AppText variant="small" tone="muted">
                  Still working. The LUMA server may be waking up, which can take up to a minute.
                </AppText>
              ) : null}
            </View>
          </View>
        ) : null}

        {error ? (
          <Banner
            tone="error"
            title={error.retry ? 'Not sent yet' : 'Something needs attention'}
            message={error.message}
            action={
              error.retry === 'ask'
                ? { label: 'Try again', icon: 'refresh', onPress: () => void send(lastQuestion.current || undefined) }
                : error.retry === 'transcribe'
                  ? { label: 'Try again', icon: 'refresh', onPress: sendRecording }
                  : error.settings
                    ? { label: 'Open phone settings', onPress: () => Linking.openSettings() }
                    : undefined
            }
            secondaryAction={{ label: 'Dismiss', onPress: () => setError(null) }}
          />
        ) : null}

        {mode === 'question' && !canRecord && online.status === 'ready' && transcriptionBlocked ? (
          <AppText variant="small" tone="muted">
            Spoken questions in {L.nativeName}: {reasonText(langCaps?.transcription.reason, 'Spoken questions')} You can type instead.
          </AppText>
        ) : null}

        <Pressable
          onPress={() => setSheet('privacy')}
          accessibilityRole="button"
          style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: t.space(2), alignSelf: 'flex-start' }}
        >
          <Icon name="lock" size={Math.round(t.size.body)} color={t.palette.accent} />
          <AppText weight="semibold" tone="accent">
            What leaves your phone
          </AppText>
        </Pressable>
      </ScrollView>

      <Sheet visible={sheet === 'language'} title="Answer language" onClose={() => setSheet(null)}>
        <ChoiceGroup<LanguageCode>
          label="LUMA answers in"
          value={lang}
          onChange={(language) => {
            t.updateProfile({ language });
            setRequestId(null); // a different language is a new request
            setSheet(null);
            announce(`Answers will be in ${languageInfo(language).nativeName}.`);
          }}
          options={LANGUAGES.map((l) => ({ value: l.code, label: l.nativeName, description: l.name === l.nativeName ? undefined : l.name }))}
        />
      </Sheet>

      <Sheet visible={sheet === 'privacy'} title="What leaves your phone" onClose={() => setSheet(null)}>
        <AppText>When you ask, LUMA sends your question, numbered lines of text from this page and your last few questions and answers to the LUMA server. The server asks OpenAI to write the answer. Your photo is not sent when you ask.</AppText>
        <AppText>When you send a recording, it goes through the LUMA server to YarnGPT, which turns it into text. LUMA deletes the recording from your phone afterwards. YarnGPT says it keeps uploaded audio for up to 12 months.</AppText>
        <AppText>When you tap Hear answer, the answer text goes to YarnGPT to make the audio, which is then saved on your phone. If LUMA's voice is not available, your phone's own voice reads it.</AppText>
      </Sheet>
    </Screen>
  );
}
