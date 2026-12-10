import { addAvatarFeature } from './main5.js';

// 同じカメラの検出結果を、まばたきの教材にも渡せるようにします。
const faceListeners = new Set();

export function onFaceExpressions(listener) {
  faceListeners.add(listener);
}

function publishFace(categories) {
  for (const listener of faceListeners) listener(categories);
}

// 5. カメラの顔の向きを読み取り、最初に検出した正面を基準に首を回します。
function addCameraControls({ THREE, vrm, modelStatus, addLog }) {
  // 正規化された骨を使い、モデルごとの首の骨の向きの違いを吸収します。
  const neck = vrm.humanoid.getNormalizedBoneNode('neck');
  if (!neck) modelStatus.textContent += '。首の骨が見つかりません。';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'カメラを開始';
  button.setAttribute('aria-pressed', 'false');
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.textContent = 'カメラを開始するときは正面を向いてください。';
  modelStatus.after(button, status);

  // 映像は顔の向きを調べるためにブラウザ内で使います。
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  const matrix = new THREE.Matrix4();
  const rotation = new THREE.Matrix4();
  const face = new THREE.Quaternion();
  const neutralInverse = new THREE.Quaternion();
  const relative = new THREE.Quaternion();
  const target = new THREE.Quaternion();
  const angles = new THREE.Euler(0, 0, 0, 'YXZ');
  let tracker;
  let stream;
  let calibrated = false;
  let lastVideoTime = -1;
  let lastDetection = -Infinity;
  let generation = 0;

  function stop(message) {
    generation += 1;
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    video.srcObject = null;
    tracker?.close();
    tracker = null;
    calibrated = false;
    publishFace(null);
    lastVideoTime = -1;
    lastDetection = -Infinity;
    target.identity();
    button.disabled = false;
    button.textContent = 'カメラを開始';
    button.setAttribute('aria-pressed', 'false');
    status.textContent = message;
  }

  button.addEventListener('click', async () => {
    if (stream) {
      stop('カメラを停止しました。');
      return;
    }
    button.disabled = true;
    status.textContent = 'カメラと顔検出を準備中…';
    const attempt = ++generation;
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('localhost の Live Server で開いてください。');
      }
      const input = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
        audio: false,
      });
      if (attempt !== generation) {
        input.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = input;
      input.getVideoTracks()[0].addEventListener('ended', () => {
        if (stream === input) stop('カメラとの接続が切れました。');
      });
      button.disabled = false;
      button.textContent = 'カメラを停止';
      button.setAttribute('aria-pressed', 'true');

      const base = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21';
      const { FilesetResolver, FaceLandmarker } = await import(`${base}/vision_bundle.mjs`);
      const files = await FilesetResolver.forVisionTasks(`${base}/wasm`);
      const detector = await FaceLandmarker.createFromOptions(files, {
        baseOptions: {
          modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
        },
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFacialTransformationMatrixes: true,
        outputFaceBlendshapes: faceListeners.size > 0,
      });
      if (attempt !== generation) {
        detector.close();
        return;
      }
      tracker = detector;
      video.srcObject = input;
      await video.play();
      if (attempt === generation) status.textContent = '正面を向いてください。';
    } catch (error) {
      if (attempt !== generation) return;
      console.error(error);
      addLog(`カメラエラー：${error.message}`);
      stop('カメラを開始できません。カメラの許可とネット接続を確認してください。');
    }
  });

  window.addEventListener('pagehide', () => stop('カメラを停止しました。'));

  return (time, delta) => {
    // 描画より少ない回数で顔を検出し、描画ごとに首をなめらかに動かします。
    if (tracker && video.readyState >= 2 && video.currentTime !== lastVideoTime && time - lastDetection >= 50) {
      lastVideoTime = video.currentTime;
      lastDetection = time;
      try {
        const result = tracker.detectForVideo(video, time);
        publishFace(result.faceBlendshapes[0]?.categories ?? null);
        const pose = result.facialTransformationMatrixes[0];
        if (pose?.data.length === 16) {
          // MediaPipe の4×4行列から、位置や大きさを除いて回転だけを取り出します。
          matrix.fromArray(pose.data);
          face.setFromRotationMatrix(rotation.extractRotation(matrix)).normalize();
          if (!calibrated) {
            neutralInverse.copy(face).invert();
            calibrated = true;
          }
          relative.multiplyQuaternions(face, neutralInverse);
          angles.setFromQuaternion(relative, 'YXZ');
          // カメラとアバターの向きに合わせて軸の符号を調整し、回転範囲を制限します。
          angles.x = THREE.MathUtils.clamp(-angles.x, -0.45, 0.45);
          angles.y = THREE.MathUtils.clamp(-angles.y, -0.65, 0.65);
          angles.z = THREE.MathUtils.clamp(angles.z, -0.45, 0.45);
          target.setFromEuler(angles);
          status.textContent = 'カメラ作動中';
        } else {
          target.identity();
          status.textContent = '顔が見つかりません。カメラの正面に入ってください。';
        }
      } catch (error) {
        console.error(error);
        addLog(`顔検出エラー：${error.message}`);
        stop('顔の検出を停止しました。カメラをもう一度開始できます。');
      }
    }
    neck?.quaternion.slerp(target, 1 - Math.exp(-12 * delta));
  };
}

void addAvatarFeature(addCameraControls);
