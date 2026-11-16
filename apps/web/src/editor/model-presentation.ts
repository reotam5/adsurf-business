import type { ModelInfo, WireType } from '../api';
import i18n from '../i18n';

export type ModelPresentation = { description?: string; tags?: string[]; iconUrl?: string };
const mediaLabel = (type: WireType) => i18n.t(({ image: '画像', video: '動画', audio: '音声', text: 'テキスト', document: 'ドキュメント' } as Record<WireType, string>)[type]);

// Describe only declared, enabled capabilities. Never infer provider identity,
// speed, quality, price or mode support from a model name or ID.
export function catalogModelPresentation(model: ModelInfo): ModelPresentation {
  const capabilities = model.capabilities;
  if (!capabilities) return {};
  const inputs = capabilities.inputs.filter(input => input.enabled !== false && !input.disabledReason);
  const tags: string[] = [];
  const details: string[] = [];
  const output = capabilities.output;
  if (output.type !== 'resolvable') details.push(i18n.t('{{media}}出力', { media: mediaLabel(output.type) }));
  else if (output.candidates.length) details.push(i18n.t('{{media}}出力（実行結果による）', { media: output.candidates.map(mediaLabel).join(' / ') }));
  for (const input of inputs) {
    if (input.role === 'reference_images' && input.accepts.includes('image')) {
      const imageOnly = input.accepts.length === 1;
      tags.push(i18n.t(imageOnly ? '参照画像' : '参照素材'));
      const count = input.max === null ? i18n.t('{{n}}枚以上', { n: input.min }) : input.min === input.max ? i18n.t('{{n}}枚', { n: input.max }) : i18n.t('{{min}}〜{{max}}枚', { min: input.min, max: input.max });
      const req = i18n.t(input.required ? '（必須）' : '（任意）');
      details.push(imageOnly
        ? i18n.t('参照画像: {{count}}{{req}}', { count, req })
        : i18n.t('参照素材: {{min}}〜{{max}}件{{req}}', { min: input.min, max: input.max ?? i18n.t('上限なし'), req }));
    }
    if (input.role === 'prompt_context' && input.accepts.includes('text')) tags.push(i18n.t('テキスト入力'));
    if (input.role === 'first_frame' && input.accepts.includes('image')) tags.push(i18n.t('開始フレーム'));
    if (input.role === 'source_image') tags.push(i18n.t('画像入力'));
    if (input.role === 'source_video') tags.push(i18n.t('動画入力'));
    if (input.role === 'speech_audio') tags.push(i18n.t('音声入力'));
    if (input.role === 'reference_image') tags.push(i18n.t('参照画像'));
    if (input.role === 'last_frame' && input.accepts.includes('image')) tags.push(i18n.t('終了フレーム'));
    if (input.mapping.kind === 'composeClips') tags.push(i18n.t('素材の合成'));
  }
  if ((capabilities.exclusiveGroups ?? []).filter(group => group.some(role => inputs.some(input => input.role === role))).length > 1) details.push(i18n.t('入力モードの併用制限あり'));
  return { description: details.join(' · '), tags: [...new Set(tags)] };
}
