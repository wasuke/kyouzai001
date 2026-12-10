// 画面の部品と、教材で使うファイル・接続先を用意します。
const modelUrl = './avatar.vrm';
const engineUrl = 'http://127.0.0.1:50021';
const canvas = document.querySelector('#avatar-canvas');
const modelStatus = document.querySelector('#model-status');
const voiceStatus = document.querySelector('#voice-status');
const recordButton = document.querySelector('#record-button');
const speakButton = document.querySelector('#speak-button');
const textArea = document.querySelector('#transcript');
const speakerInput = document.querySelector('#speaker');
const audioPlayer = document.querySelector('#audio-player');
const voiceLog = document.querySelector('#voice-log');

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
// VOICEVOX の母音記号を、three-vrm が使う口の名前に対応させます。
const vowelShapes = { a: 'aa', i: 'ih', u: 'ou', e: 'ee', o: 'oh' };
let mouthTimeline = [];
let playing = false;
let busy = false;
let audioUrl;

// 1. VRM を読み込み、カメラと照明を置いて毎フレーム描画します。
async function showAvatar() {
  let libraries;
  try {
    libraries = await Promise.all([
      import('three'),
      import('three/addons/loaders/GLTFLoader.js'),
      import('@pixiv/three-vrm'),
    ]);
  } catch (error) {
    modelStatus.textContent = '3Dライブラリを取得できません。インターネット接続を確認してください。';
    console.error(error);
    return;
  }

  const [THREE, { GLTFLoader }, { VRMLoaderPlugin, VRMUtils }] = libraries;
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  } catch (error) {
    modelStatus.textContent = '3D表示を開始できません。Chrome の WebGL が使えるか確認してください。';
    console.error(error);
    return;
  }

  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));

  let vrm;
  try {
    const gltf = await loader.loadAsync(modelUrl);
    vrm = gltf.userData.vrm;
    if (!vrm) throw new Error('VRM データが見つかりません。');
  } catch (error) {
    modelStatus.textContent = 'avatar.vrm を読み込めません。同じフォルダに VRM 0.x のファイルを置いてください。';
    console.error(error);
    renderer.dispose();
    return;
  }

  // VRM 0.x のモデルを、正面から表示できる向きに回します。
  VRMUtils.rotateVRM0(vrm);
  const scene = new THREE.Scene();
  scene.add(vrm.scene);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb2c4c2, 1.6));
  const light = new THREE.DirectionalLight(0xffffff, 2);
  light.position.set(1, 2, 3);
  scene.add(light);

  // 頭の骨より少し上にカメラを向け、顔と口の動きを大きく映します。
  const bounds = new THREE.Box3().setFromObject(vrm.scene);
  const height = bounds.getSize(new THREE.Vector3()).y;
  const head = vrm.humanoid.getRawBoneNode('head');
  const target = head
    ? head.getWorldPosition(new THREE.Vector3())
    : bounds.getCenter(new THREE.Vector3());
  target.y += height * 0.05;
  const camera = new THREE.PerspectiveCamera(32, 1, 0.01, 100);

  const resize = () => {
    const width = canvas.clientWidth;
    const viewHeight = canvas.clientHeight;
    if (!width || !viewHeight) return;
    camera.aspect = width / viewHeight;
    camera.position.copy(target);
    // 縦長の画面では少し引いて、顔の左右が切れにくくします。
    camera.position.z += height * 0.38 / Math.min(camera.aspect, 1);
    camera.lookAt(target);
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, viewHeight, false);
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  const expressions = vrm.expressionManager;
  const mouthShapes = Object.values(vowelShapes).filter((name) => expressions?.getExpression(name));
  const missing = Object.entries(vowelShapes)
    .filter(([, name]) => !mouthShapes.includes(name))
    .map(([vowel]) => vowel);
  modelStatus.textContent = missing.length
    ? `アバターを表示しました。未登録の口の形：${missing.join('、')}`
    : 'アバターの準備ができました';

  let previousTime = performance.now();
  renderer.setAnimationLoop((time) => {
    const delta = Math.max(0, Math.min((time - previousTime) / 1000, 0.1));
    previousTime = time;

    // プレーヤーの位置を読むので、聞き直しや途中への移動でも同期します。
    const activeMouth = playing && !audioPlayer.seeking
      ? mouthAt(mouthTimeline, audioPlayer.currentTime)
      : null;
    for (const name of mouthShapes) {
      const weight = expressions.getValue(name);
      expressions.setValue(name, playing && !audioPlayer.seeking
        ? THREE.MathUtils.damp(weight, name === activeMouth ? 1 : 0, 34, delta)
        : 0);
    }
    for (const update of avatarUpdates) update(time, delta);
    vrm.update(delta);
    renderer.render(scene, camera);
  });
  return { THREE, vrm, modelStatus, addLog };
}

// 2. 音声認識は一度に一文。確定した文字を表示し、マイクが止まってから発話します。
if (SpeechRecognition) {
  const recognition = new SpeechRecognition();
  recognition.lang = 'ja-JP';
  recognition.continuous = false;
  recognition.interimResults = false;
  let recognizedText = '';
  let recognitionFailed = false;

  recognition.onstart = () => {
    voiceStatus.textContent = '状態：録音中';
  };

  recognition.onresult = (event) => {
    const result = event.results[event.resultIndex][0];
    recognizedText = result.transcript.trim();
    textArea.value = recognizedText;
    const confidence = Number.isFinite(result.confidence) ? result.confidence.toFixed(2) : '取得できませんでした';
    addLog(`認識結果：${recognizedText}\n信頼度：${confidence}`);
  };

  recognition.onerror = (event) => {
    recognitionFailed = true;
    addLog(`音声認識エラー：${event.error}`);
    const messages = {
      'not-allowed': 'Chrome でマイクの使用を許可してください。',
      'audio-capture': 'マイクが接続されているか確認してください。',
      'no-speech': '声を検出できませんでした。もう一度話してください。',
      network: '音声認識サービスに接続できません。ネット接続を確認してください。',
    };
    voiceStatus.textContent = messages[event.error] || `音声認識エラー（${event.error}）`;
  };

  recognition.onend = () => {
    if (!recognitionFailed && recognizedText) {
      void speak(recognizedText);
      return;
    }
    if (!recognitionFailed) voiceStatus.textContent = '認識結果がありません。もう一度話してください。';
    setBusy(false);
  };

  recordButton.addEventListener('click', () => {
    setBusy(true);
    recognizedText = '';
    recognitionFailed = false;
    voiceStatus.textContent = '状態：マイクの準備中';
    try {
      recognition.start();
    } catch (error) {
      console.error(error);
      voiceStatus.textContent = '録音を開始できません。Chrome の音声とマイクの設定を確認してください。';
      setBusy(false);
    }
  });
}

speakButton.addEventListener('click', () => {
  if (busy) return;
  const text = textArea.value.trim();
  if (text) {
    void speak(text);
  } else {
    voiceStatus.textContent = '読み上げる文章を入力してください。';
    textArea.focus();
  }
});

function setBusy(value) {
  busy = value;
  recordButton.disabled = busy || playing || !SpeechRecognition;
  speakButton.disabled = busy || playing;
  speakerInput.disabled = busy || playing;
  audioPlayer.controls = !busy;
}

function addLog(message) {
  const entry = document.createElement('div');
  entry.textContent = `[${new Date().toLocaleTimeString()}] ${message}`;
  voiceLog.append(entry);
  voiceLog.scrollTop = voiceLog.scrollHeight;
}

// 3. VOICEVOX に文章を送り、読み上げ設定を受け取ってから WAV 音声を作ります。
async function speak(text) {
  const speakerNumber = speakerInput.valueAsNumber;
  if (!Number.isSafeInteger(speakerNumber) || speakerNumber < 0) {
    setBusy(false);
    voiceStatus.textContent = '話者番号に0以上の整数を入力してください。';
    speakerInput.focus();
    return;
  }
  const speakerId = String(speakerNumber);
  setBusy(true);
  voiceStatus.textContent = '状態：音声を合成中';
  try {
    const queryParams = new URLSearchParams({ text, speaker: speakerId });
    const query = await fetch(`${engineUrl}/audio_query?${queryParams}`, { method: 'POST' });
    if (!query.ok) throw new Error(`audio_query (${query.status})`);

    const settings = await query.json();
    const timeline = buildMouthTimeline(settings);
    // 疑問文の末尾に合成時だけ音が追加される機能を切り、発音表とそろえます。
    const wav = await fetch(`${engineUrl}/synthesis?speaker=${speakerId}&enable_interrogative_upspeak=false`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
    if (!wav.ok) throw new Error(`synthesis (${wav.status})`);

    const nextAudioUrl = URL.createObjectURL(await wav.blob());
    mouthTimeline = timeline;
    audioPlayer.src = nextAudioUrl;
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = nextAudioUrl;
    try {
      await audioPlayer.play();
    } catch (error) {
      addLog(`自動再生エラー：${error.message}`);
      voiceStatus.textContent = '下のプレーヤーの再生ボタンを押してください。';
    }
  } catch (error) {
    console.error(error);
    addLog(`VOICEVOXエラー：${error.message}`);
    voiceStatus.textContent = '読み上げに失敗しました。VOICEVOX を起動し、実行手順の接続先を確認してください。';
  } finally {
    setBusy(false);
  }
}

audioPlayer.addEventListener('playing', () => {
  playing = true;
  setBusy(busy);
  voiceStatus.textContent = '状態：アバターが発話中';
});

audioPlayer.addEventListener('pause', () => {
  playing = false;
  setBusy(busy);
  if (!busy && !audioPlayer.ended) voiceStatus.textContent = '状態：一時停止中';
});

audioPlayer.addEventListener('ended', () => {
  playing = false;
  setBusy(busy);
  voiceStatus.textContent = '状態：読み上げ完了';
});

// 4. VOICEVOX の音素の長さを足して、各母音の開始・終了時刻を作ります。
function buildMouthTimeline(query) {
  const timeline = [];
  const speed = query.speedScale;
  const framesPerSecond = 93.75; // VOICEVOX の合成処理と同じ時間の単位
  function frames(seconds) {
    const value = seconds / speed * framesPerSecond;
    const lower = Math.floor(value);
    // VOICEVOX と同じく、ちょうど中間の値は偶数側へ丸めます。
    return value - lower === 0.5 ? lower + lower % 2 : Math.round(value);
  }

  let position = frames(query.prePhonemeLength);
  for (const phrase of query.accent_phrases) {
    for (const mora of phrase.moras) {
      position += frames(mora.consonant_length ?? 0);
      const start = position;
      position += frames(mora.vowel_length);
      // 大文字の I や U は無声化した母音です。口の形には小文字と同じものを使います。
      const shape = vowelShapes[mora.vowel.toLowerCase()];
      if (shape && position > start) {
        timeline.push({ start: start / framesPerSecond, end: position / framesPerSecond, shape });
      }
    }
    if (phrase.pause_mora) {
      const pause = query.pauseLength ?? phrase.pause_mora.vowel_length;
      position += frames(pause * (query.pauseLengthScale ?? 1));
    }
  }
  return timeline;
}

function mouthAt(timeline, seconds) {
  // 発音区間の一覧から、今の再生位置に当たる区間を二分探索します。
  let left = 0;
  let right = timeline.length - 1;
  while (left <= right) {
    const middle = Math.floor((left + right) / 2);
    const segment = timeline[middle];
    if (seconds < segment.start) right = middle - 1;
    else if (seconds >= segment.end) left = middle + 1;
    else return segment.shape;
  }
  return null;
}

setBusy(false);
voiceStatus.textContent = SpeechRecognition
  ? '状態：待機中'
  : 'このブラウザでは音声認識を利用できません。文章を直接入力して読み上げられます。';
// 後から読み込んだ教材が、アバターの準備を待って処理を追加できます。
const avatarUpdates = [];
const avatarReady = showAvatar();

export async function addAvatarFeature(setup) {
  const avatar = await avatarReady;
  if (avatar) avatarUpdates.push(setup(avatar));
}
