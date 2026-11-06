import type { ModelInfo, WireType } from '../api';

export type ModelPresentation = { description?: string; tags?: string[]; iconUrl?: string };
const mediaLabels: Record<WireType, string> = { image: '画像', video: '動画', audio: '音声', text: 'テキスト' };

// Describe only declared, enabled capabilities. Never infer provider identity,
// speed, quality, price or mode support from a model name or ID.
export function catalogModelPresentation(model: ModelInfo): ModelPresentation {
  const capabilities = model.capabilities;
  if (!capabilities) return {};
  const inputs = capabilities.inputs.filter(input => input.enabled !== false && !input.disabledReason);
  const tags: string[] = [];
  const details: string[] = [];
  const output = capabilities.output;
  if (output.type !== 'resolvable') details.push(`${mediaLabels[output.type]}出力`);
  else if (output.candidates.length) details.push(`${output.candidates.map(type => mediaLabels[type]).join(' / ')}出力（実行結果による）`);
  for (const input of inputs) {
    if (input.role === 'reference_images' && input.accepts.includes('image')) {
      const imageOnly = input.accepts.length === 1;
      tags.push(imageOnly ? '参照画像' : '参照素材');
      const count = input.max === null ? `${input.min}枚以上` : input.min === input.max ? `${input.max}枚` : `${input.min}〜${input.max}枚`;
      details.push(imageOnly ? `参照画像${count}${input.required ? '（必須）' : '（任意）'}` : `参照素材${input.min}〜${input.max ?? '上限なし'}件${input.required ? '（必須）' : '（任意）'}`);
    }
    if (input.role === 'prompt_context' && input.accepts.includes('text')) tags.push('テキスト入力');
    if (input.role === 'first_frame' && input.accepts.includes('image')) tags.push('開始フレーム');
    if (input.role === 'source_image') tags.push('画像入力');
    if (input.role === 'source_video') tags.push('動画入力');
    if (input.role === 'speech_audio') tags.push('音声入力');
    if (input.role === 'reference_image') tags.push('参照画像');
    if (input.role === 'last_frame' && input.accepts.includes('image')) tags.push('終了フレーム');
    if (input.mapping.kind === 'composeClips') tags.push('素材の合成');
  }
  if ((capabilities.exclusiveGroups ?? []).filter(group => group.some(role => inputs.some(input => input.role === role))).length > 1) details.push('入力モードの併用制限あり');
  return { description: details.join(' · '), tags: [...new Set(tags)] };
}
