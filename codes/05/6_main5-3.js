import { addAvatarFeature } from './main5.js';
import { onFaceExpressions } from './main5-2.js';

// 6. カメラで測った左右のまぶたの閉じ具合を、VRM の表情に渡します。
void addAvatarFeature(({ THREE, vrm, modelStatus }) => {
  const expressions = vrm.expressionManager;
  const individualEyes = Boolean(expressions?.getExpression('blinkLeft')
    && expressions.getExpression('blinkRight'));
  const eyelidShapes = individualEyes
    ? ['blinkLeft', 'blinkRight']
    : expressions?.getExpression('blink') ? ['blink'] : [];

  if (!eyelidShapes.length) {
    modelStatus.textContent += '。まばたきの表情が見つかりません。';
    return () => {};
  }

  let left = 0;
  let right = 0;
  onFaceExpressions((categories) => {
    // スコアの小さな揺れを除き、閉じたときは 1 に近づけます。
    const leftScore = categories?.find(({ categoryName }) => categoryName === 'eyeBlinkLeft')?.score ?? 0;
    const rightScore = categories?.find(({ categoryName }) => categoryName === 'eyeBlinkRight')?.score ?? 0;
    // 鏡写しでは、撮影された右目の動きをアバターの左目に反映します。
    left = THREE.MathUtils.smoothstep(rightScore, 0.2, 0.75);
    right = THREE.MathUtils.smoothstep(leftScore, 0.2, 0.75);
  });

  return (_time, delta) => {
    // 両目用の表情だけを持つモデルでは、左右の平均でまばたきします。
    const targets = individualEyes ? [left, right] : [(left + right) / 2];
    for (const [index, name] of eyelidShapes.entries()) {
      const weight = expressions.getValue(name);
      expressions.setValue(name, THREE.MathUtils.damp(weight, targets[index], 35, delta));
    }
  };
});
