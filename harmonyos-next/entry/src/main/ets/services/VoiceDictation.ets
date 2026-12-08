import { abilityAccessCtrl, common } from '@kit.AbilityKit';
import { audio } from '@kit.AudioKit';
import { speechRecognizer } from '@kit.CoreSpeechKit';

export type VoicePhase = 'idle' | 'starting' | 'recording' | 'finishing' | 'review' | 'error';

export interface VoiceView {
  phase: VoicePhase;
  text: string;
  message: string;
}

export interface VoiceDraft {
  text: string;
  caret: number;
}

export function voiceDictationSupported(): boolean {
  return canIUse('SystemCapability.AI.SpeechRecognizer');
}

export function insertDictation(draft: string, text: string, caret: number): VoiceDraft {
  let position = Number.isInteger(caret) && caret >= 0 && caret <= draft.length ? caret : draft.length;
  const left = draft.charCodeAt(position - 1);
  const right = draft.charCodeAt(position);
  if (left >= 0xD800 && left <= 0xDBFF && right >= 0xDC00 && right <= 0xDFFF) position++;
  const insertion = text.trim();
  return { text: draft.slice(0, position) + insertion + draft.slice(position), caret: position + insertion.length };
}

interface VoiceRun {
  id: string;
  engine?: speechRecognizer.SpeechRecognitionEngine;
  mic?: audio.AudioCapturer;
  startCapture?: Promise<void>;
  listening: boolean;
  finishing: boolean;
  timer: number;
  confirmed: string;
  frame: Uint8Array;
  frameLength: number;
}

const PCM_FRAME_BYTES = 640;

export class VoiceDictation {
  private run?: VoiceRun;
  private preparing: boolean = false;
  private releasing?: Promise<void>;
  private sequence: number = 0;
  private readonly context: common.UIAbilityContext;
  private readonly update: (view: VoiceView) => void;

  constructor(context: common.UIAbilityContext, update: (view: VoiceView) => void) {
    this.context = context;
    this.update = update;
  }

  async start(): Promise<void> {
    if (this.run) return;
    if (this.preparing || this.releasing) {
      this.show('error', '', '语音服务正在释放，请稍后重试。');
      return;
    }
    if (!voiceDictationSupported()) {
      this.show('error', '', '此设备无法使用系统离线语音识别。');
      return;
    }
    const run: VoiceRun = { id: 'dsh_' + Date.now() + '_' + (++this.sequence), listening: false, finishing: false,
      timer: -1, confirmed: '', frame: new Uint8Array(PCM_FRAME_BYTES), frameLength: 0 };
    this.run = run;
    this.preparing = true;
    this.show('starting', '', '正在准备录音…');
    try {
      const permission = await abilityAccessCtrl.createAtManager()
        .requestPermissionsFromUser(this.context, ['ohos.permission.MICROPHONE']);
      if (this.run !== run) return;
      if (permission.authResults[0] !== abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED) {
        this.fail(run, '麦克风权限未授予。可在系统设置中允许后重试。');
        return;
      }
      run.timer = setTimeout(() => this.fail(run, '语音服务启动超时，请重试。'), 8000);
      const engine = await speechRecognizer.createEngine({ language: 'zh-CN', online: 1 });
      if (this.run !== run) {
        this.shutdown(engine);
        return;
      }
      run.engine = engine;
      const mic = await audio.createAudioCapturer({
        streamInfo: { samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_16000, channels: audio.AudioChannel.CHANNEL_1,
          sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE, encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW },
        capturerInfo: { source: audio.SourceType.SOURCE_TYPE_VOICE_RECOGNITION, capturerFlags: 0 }
      });
      if (this.run !== run) {
        await mic.release().catch(() => {});
        return;
      }
      run.mic = mic;
      engine.setListener({
        onStart: (id: string, _message: string) => { if (id === run.id) void this.capture(run, mic, engine); },
        onEvent: (_id: string, _code: number, _message: string) => {},
        onResult: (id: string, result: speechRecognizer.SpeechRecognitionResult) => {
          if (id === run.id) this.result(run, result);
        },
        onComplete: (id: string, _message: string) => { if (id === run.id) this.complete(run); },
        onError: (id: string, _code: number, _message: string) => {
          if (id === run.id) this.fail(run, '语音识别中断，请重试。');
        }
      });
      run.listening = true;
      engine.startListening({ sessionId: run.id,
        audioInfo: { audioType: 'pcm', sampleRate: 16000, soundChannel: 1, sampleBit: 16 } });
    } catch (_error) {
      this.fail(run, '未能启动离线语音识别，请检查系统语音服务和麦克风。');
    } finally {
      this.preparing = false;
    }
  }

  stop(): void {
    const run = this.run;
    const engine = run?.engine;
    if (!run || !engine || !run.startCapture || run.finishing) return;
    run.finishing = true;
    this.releaseMic(run);
    clearTimeout(run.timer);
    run.timer = setTimeout(() => this.fail(run, '语音识别结束超时，请重试。'), 4000);
    this.show('finishing', run.confirmed, '正在完成转写…');
    try {
      if (run.frameLength) engine.writeAudio(run.id, run.frame);
      if (this.run === run) engine.finish(run.id);
    } catch (_error) {
      this.fail(run, '未能完成语音识别，请重试。');
    }
  }

  cancel(): void {
    if (this.run) this.close(this.run, true);
  }

  private async capture(run: VoiceRun, mic: audio.AudioCapturer,
    engine: speechRecognizer.SpeechRecognitionEngine): Promise<void> {
    if (this.run !== run || run.startCapture) return;
    try {
      mic.on('readData', (buffer: ArrayBuffer) => this.write(run, engine, new Uint8Array(buffer)));
      run.startCapture = mic.start();
      await run.startCapture;
      if (this.run !== run || run.finishing) return;
      clearTimeout(run.timer);
      run.timer = setTimeout(() => this.stop(), 59000);
      this.show('recording', run.confirmed, '正在录音…');
    } catch (_error) {
      this.fail(run, '无法使用麦克风，请重试。');
    }
  }

  private write(run: VoiceRun, engine: speechRecognizer.SpeechRecognitionEngine, data: Uint8Array): void {
    if (this.run !== run || run.finishing) return;
    try {
      let offset = 0;
      while (offset < data.length && this.run === run && !run.finishing) {
        const length = Math.min(data.length - offset, PCM_FRAME_BYTES - run.frameLength);
        run.frame.set(data.subarray(offset, offset + length), run.frameLength);
        run.frameLength += length;
        offset += length;
        if (run.frameLength === PCM_FRAME_BYTES) {
          const frame = run.frame;
          run.frame = new Uint8Array(PCM_FRAME_BYTES);
          run.frameLength = 0;
          engine.writeAudio(run.id, frame);
        }
      }
    } catch (_error) {
      this.fail(run, '语音识别中断，请重试。');
    }
  }

  private result(run: VoiceRun, result: speechRecognizer.SpeechRecognitionResult): void {
    if (this.run !== run) return;
    if (result.isFinal || result.isLast) run.confirmed += result.result;
    if (result.isLast) {
      this.complete(run);
    } else {
      this.show(run.finishing ? 'finishing' : 'recording',
        run.confirmed + (result.isFinal ? '' : result.result), run.finishing ? '正在完成转写…' : '正在录音…');
    }
  }

  private complete(run: VoiceRun): void {
    if (this.run !== run) return;
    const text = run.confirmed.trim();
    this.close(run, false);
    if (text) this.show('review', text, '确认文字后可插入草稿。');
    else this.show('error', '', '未识别到文字，请重试。');
  }

  private fail(run: VoiceRun, message: string): void {
    if (this.run !== run) return;
    this.close(run, true);
    this.show('error', '', message);
  }

  private close(run: VoiceRun, cancel: boolean): void {
    this.run = undefined;
    clearTimeout(run.timer);
    this.releaseMic(run);
    const engine = run.engine;
    if (engine) {
      if (cancel && run.listening) {
        try { engine.cancel(run.id); } catch (_error) {}
      }
      this.shutdown(engine);
    }
  }

  private releaseMic(run: VoiceRun): void {
    const mic = run.mic;
    if (!mic) return;
    run.mic = undefined;
    try { mic.off('readData'); } catch (_error) {}
    this.releasing = this.disposeMic(mic, run.startCapture).finally(() => { this.releasing = undefined; });
  }

  private async disposeMic(mic: audio.AudioCapturer, started?: Promise<void>): Promise<void> {
    if (started) {
      try {
        await started;
        await mic.stop();
      } catch (_error) {}
    }
    try { await mic.release(); } catch (_error) {}
  }

  private shutdown(engine: speechRecognizer.SpeechRecognitionEngine): void {
    try { engine.shutdown(); } catch (_error) {}
  }

  private show(phase: VoicePhase, text: string, message: string): void {
    this.update({ phase: phase, text: text, message: message });
  }
}
