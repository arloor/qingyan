/**
 * 语音输入：基于浏览器原生 Web Speech API（Edge / Chrome / Safari 支持）。
 * 只做「说话 → 文字」，识别结果交给调用方塞进输入框，由学生确认后再发送。
 */

const RecognitionCtor = () => window.SpeechRecognition || window.webkitSpeechRecognition || null;

export const speechSupported = () => Boolean(RecognitionCtor());

/** 浏览器错误码 → 学生看得懂的话 */
export function speechErrorMessage(code) {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
    case 'permission-denied':
      return '麦克风权限没打开。点地址栏左侧的图标，允许使用麦克风后再试。';
    case 'network':
      return '语音识别连不上服务（浏览器语音识别需要访问外网）。可以直接打字，或检查网络后重试。';
    case 'no-speech':
      return '没听到声音，靠近一点再说一次。';
    case 'audio-capture':
      return '没有找到可用的麦克风，检查一下设备是否接好。';
    case 'aborted':
      return '';
    case 'language-not-supported':
      return '当前浏览器不支持中文语音识别，请直接打字。';
    default:
      return '语音识别没成功，可以直接打字，或再试一次。';
  }
}

/**
 * 创建一次语音输入会话。
 * @param {object} opts
 * @param {(text:string)=>void} opts.onText  实时的完整文本（含临时结果）
 * @param {(text:string)=>void} opts.onFinal 结束时的最终文本
 * @param {(msg:string)=>void} opts.onError  可读的错误提示
 * @param {(state:'listening'|'idle')=>void} opts.onStateChange
 * @param {(seconds:number)=>void} opts.onTick 录音计时（每 0.5 秒）
 */
export function createSpeechInput({ onText, onFinal, onError, onStateChange, onTick } = {}) {
  const Ctor = RecognitionCtor();
  let recognition = null;
  let active = false;
  let manualStop = false;
  let finalText = '';
  let allText = '';
  let startedAt = 0;
  let timer = null;

  function buildRecognition() {
    const rec = new Ctor();
    rec.lang = 'zh-CN';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      finalText = '';
      let interim = '';
      for (let i = 0; i < event.results.length; i += 1) {
        const result = event.results[i];
        const transcript = result[0]?.transcript ?? '';
        if (result.isFinal) finalText += transcript;
        else interim += transcript;
      }
      allText = finalText + interim;
      onText?.(allText);
    };

    rec.onerror = (event) => {
      if (event.error === 'aborted') return;
      const msg = speechErrorMessage(event.error);
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed' || event.error === 'audio-capture') {
        hardStop();
      }
      if (msg) onError?.(msg);
    };

    // Chrome 在一句话后会自动 end，录音期间续上；用户主动停止时收尾
    rec.onend = () => {
      if (manualStop) {
        manualStop = false;
        finish();
        return;
      }
      if (active) {
        try {
          rec.start();
        } catch {
          hardStop();
        }
      }
    };

    return rec;
  }

  function finish() {
    active = false;
    clearInterval(timer);
    timer = null;
    recognition = null;
    onStateChange?.('idle');
    const text = (finalText || allText).trim();
    onFinal?.(text);
  }

  /** 意外终止：不交出文本，避免把半句话当结果 */
  function hardStop() {
    active = false;
    manualStop = false;
    clearInterval(timer);
    timer = null;
    recognition = null;
    onStateChange?.('idle');
  }

  function start() {
    if (active || !Ctor) return false;
    active = true;
    manualStop = false;
    finalText = '';
    allText = '';
    startedAt = Date.now();
    try {
      recognition = buildRecognition();
      recognition.start();
    } catch {
      hardStop();
      onError?.('麦克风启动失败，请直接打字，或刷新页面再试。');
      return false;
    }
    onStateChange?.('listening');
    timer = setInterval(() => {
      onTick?.(Math.round((Date.now() - startedAt) / 1000));
    }, 500);
    return true;
  }

  function stop() {
    if (!active) return;
    manualStop = true;
    try {
      recognition?.stop();
    } catch {
      hardStop();
      finish();
    }
  }

  function toggle() {
    if (active) {
      stop();
      return false;
    }
    return start();
  }

  return {
    get active() {
      return active;
    },
    get elapsed() {
      return startedAt ? Math.round((Date.now() - startedAt) / 1000) : 0;
    },
    start,
    stop,
    toggle,
  };
}
