// 画面の部品と、教材で使うファイル・接続先を用意します。
const modelUrl = './avatar.vrm';
const engineUrl = 'http://127.0.0.1:50021';
const speakerId = '3'; // ずんだもん（ノーマル）のスタイル ID
const canvas = document.querySelector('#avatar-canvas');
const modelStatus = document.querySelector('#model-status');
const voiceStatus = document.querySelector('#voice-status');
const recordButton = document.querySelector('#record-button');
const speakButton = document.querySelector('#speak-button');
const textArea = document.querySelector('#transcript');

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const AudioContext = window.AudioContext || window.webkitAudioContext;
let audioContext;
let analyser;
let waveform;
let playing = false;
let busy = false;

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

  // three-vrm は VRM 0.x の口の形「A」を 'aa' という名前で読み込みます。
  const expressions = vrm.expressionManager;
  const hasMouth = Boolean(expressions?.getExpression('aa'));
  modelStatus.textContent = hasMouth
    ? 'アバターの準備ができました'
    : 'アバターを表示しました。口の形「A」が見つからないため、口パクはできません。';

  let previousTime = performance.now();
  let mouth = 0;
  renderer.setAnimationLoop((time) => {
    const delta = Math.min((time - previousTime) / 1000, 0.1);
    previousTime = time;

    if (hasMouth) {
      // 開き具合を少しずつ変えると、音量の変化で口が急に動くのを防げます。
      mouth = playing ? THREE.MathUtils.damp(mouth, mouthTarget(), 22, delta) : 0;
      expressions.setValue('aa', mouth);
    }
    vrm.update(delta);
    renderer.render(scene, camera);
  });
}

// 2. 音声認識は一度に一文。確定した文字を表示し、マイクが止まってから発話します。
if (SpeechRecognition && AudioContext) {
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
  };

  recognition.onerror = (event) => {
    recognitionFailed = true;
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

  recordButton.addEventListener('click', async () => {
    setBusy(true);
    recognizedText = '';
    recognitionFailed = false;
    voiceStatus.textContent = '状態：マイクの準備中';
    try {
      // 音を再生できる状態にするには、ボタンを押した直後に resume() を呼びます。
      await prepareAudio();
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
  recordButton.disabled = busy || !SpeechRecognition || !AudioContext;
  speakButton.disabled = busy || !AudioContext;
}

function prepareAudio() {
  if (!audioContext) {
    audioContext = new AudioContext();
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    waveform = new Float32Array(analyser.fftSize);
    analyser.connect(audioContext.destination);
  }
  return audioContext.resume();
}

// 3. VOICEVOX に文章を送り、読み上げ設定を受け取ってから WAV 音声を作ります。
async function speak(text) {
  setBusy(true);
  voiceStatus.textContent = '状態：音声を合成中';
  let source;
  try {
    await prepareAudio();
    const queryParams = new URLSearchParams({ text, speaker: speakerId });
    const query = await fetch(`${engineUrl}/audio_query?${queryParams}`, { method: 'POST' });
    if (!query.ok) throw new Error(`audio_query (${query.status})`);

    const settings = await query.json();
    const wav = await fetch(`${engineUrl}/synthesis?speaker=${speakerId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
    if (!wav.ok) throw new Error(`synthesis (${wav.status})`);

    // 同じ音を解析器に通してからスピーカーへ送ると、再生に合わせて口を動かせます。
    source = audioContext.createBufferSource();
    source.buffer = await audioContext.decodeAudioData(await wav.arrayBuffer());
    source.connect(analyser);
    const ended = new Promise((resolve) => source.addEventListener('ended', resolve, { once: true }));
    source.start();
    playing = true;
    voiceStatus.textContent = '状態：アバターが発話中';
    await ended;
    voiceStatus.textContent = '状態：読み上げ完了';
  } catch (error) {
    console.error(error);
    voiceStatus.textContent = '読み上げに失敗しました。VOICEVOX を起動し、実行手順の接続先を確認してください。';
  } finally {
    playing = false;
    source?.disconnect();
    setBusy(false);
  }
}

// 4. 波形の値を二乗して平均し、平方根を取ると音の大きさ（RMS）になります。
function mouthTarget() {
  analyser.getFloatTimeDomainData(waveform);
  let sum = 0;
  for (const sample of waveform) sum += sample * sample;
  const rms = Math.sqrt(sum / waveform.length);

  // 小さな音を切り捨て、残った音量を口の開き具合 0〜1 に変換します。式の最後の数字を変えると口の開き具合の感度を調整できます。
  return Math.min(1, Math.max(0, (rms - 0.012) * 10));
}

setBusy(false);
voiceStatus.textContent = !AudioContext
  ? 'このブラウザでは Web Audio API を利用できません。'
  : SpeechRecognition
    ? '状態：待機中'
    : 'このブラウザでは音声認識を利用できません。文章を直接入力して読み上げられます。';
void showAvatar();
