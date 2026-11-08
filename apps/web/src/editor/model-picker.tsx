import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { ModelInfo } from '../api';
import './model-picker.css';
import { catalogModelPresentation, type ModelPresentation } from './model-presentation';
import { AnchoredPanel } from './anchored-panel';
import { useTranslation } from 'react-i18next';
export type { ModelPresentation } from './model-presentation';

// Presentation metadata is derived only from verified catalog data. Absence is
// intentional: model IDs cannot establish quality, speed, cost or provider art.
export type ModelPickerProps = {
  models: ModelInfo[]; value: string; onValueChange: (modelId: string) => void;
  disabled?: boolean; label?: string;
  presentation?: Record<string, ModelPresentation>;
  recentIds?: string[];
};
export function ModelPicker({ models, value, onValueChange, disabled = false, label, presentation = {}, recentIds }: ModelPickerProps) {
  const { t } = useTranslation();
  const labelText = label ?? t('モデル');
  const [open, setOpen] = useState(false), [query, setQuery] = useState(''), [tag, setTag] = useState<string | null>(null);
  const [sessionRecent, setSessionRecent] = useState<string[]>([]), [active, setActive] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null), search = useRef<HTMLInputElement>(null);
  const metadata = Object.fromEntries(models.map(model => [model.id, presentation[model.id] ?? catalogModelPresentation(model)]));
  const selected = models.find(m => m.id === value);
  const tags = [...new Set(models.flatMap(m => metadata[m.id]?.tags ?? []))];
  const q = query.trim().toLocaleLowerCase();
  const filtered = models.filter(m => (!tag || metadata[m.id]?.tags?.includes(tag)) && (!q || [m.label, m.id, metadata[m.id]?.description, ...(metadata[m.id]?.tags ?? [])].some(v => v?.toLocaleLowerCase().includes(q))));
  const recent = [...new Set(recentIds ?? sessionRecent)].flatMap(id => { const m = filtered.find(m => m.id === id); return m ? [m] : []; }).slice(0, 3);
  const available = filtered.filter(m => m.executable !== false && !m.disabledReason);
  const close = (focus = true) => { setOpen(false); if (focus) trigger.current?.focus(); };
  const choose = (m: ModelInfo) => {
    if (disabled || m.executable === false || !!m.disabledReason || !models.some(x => x.id === m.id)) return;
    if (m.id === value) { close(); return; }
    setSessionRecent(ids => [m.id, ...ids.filter(id => id !== m.id)].slice(0, 3));
    onValueChange(m.id); close();
  };
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  useEffect(() => { if (tag && !tags.includes(tag)) setTag(null); }, [tag, tags.join('|')]);
  // No autofocus on open (user 2026-11-07, phonemsg-01M6W2SDPAZV06362M0KF0W544): explicit
  // selection focuses search; avoids mobile keyboard/zoom on open. Tab still reaches it.
  // Veil, placement, outside-click and document-level Esc come from AnchoredPanel.
  useEffect(() => { if (!available.some(m => m.id === active)) setActive(available[0]?.id ?? null); }, [query, tag, models, active]);
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const panelEl = e.currentTarget;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); const index = available.findIndex(m => m.id === active), direction = e.key === 'ArrowDown' ? 1 : -1;
      const next = available[(index + direction + available.length) % available.length]; if (next) { setActive(next.id); panelEl.querySelector<HTMLElement>(`[data-model-index="${filtered.indexOf(next)}"]`)?.scrollIntoView({ block: 'nearest' }); }
    }
    if (e.key === 'Enter' && e.target === search.current) { e.preventDefault(); const m = available.find(m => m.id === active) ?? available[0]; if (m) choose(m); }
    if (e.key === 'Tab') {
      const controls = [...panelEl.querySelectorAll<HTMLElement>('input,button:not(:disabled)')];
      const first = controls[0], last = controls.at(-1);
      if (e.shiftKey && e.target === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && e.target === last) { e.preventDefault(); first?.focus(); }
    }
  };
  const row = (m: ModelInfo, section: string) => {
    const meta = metadata[m.id], blocked = m.executable === false || !!m.disabledReason;
    return <button type="button" key={`${section}:${m.id}`} data-model-index={filtered.indexOf(m)} className={`model-picker-row ${active === m.id ? 'is-active' : ''}`} aria-pressed={value === m.id} disabled={blocked} title={m.disabledReason} onPointerMove={() => setActive(m.id)} onClick={() => choose(m)}>
      <span className="model-picker-icon" aria-hidden="true">{meta?.iconUrl ? <img src={meta.iconUrl} alt="" /> : m.label.slice(0, 1)}</span>
      <span className="model-picker-copy"><span className="model-picker-name">{m.label}{value === m.id && <Check size={12} aria-label={t("選択中")} />}</span><small>{m.disabledReason || meta?.description || m.id}</small></span>
    </button>;
  };
  return <><button ref={trigger} type="button" className="option-trigger node-model-select model-picker-trigger nodrag" aria-label={labelText} aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => { setQuery(''); setTag(null); setActive(value); setOpen(v => !v); }} onKeyDown={e => { e.stopPropagation(); if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); } if (e.key === 'Escape' && open) { e.preventDefault(); close(); } }}><span>{selected?.label ?? (value || t('選択してください'))}</span><ChevronDown size={12} /></button>
    <AnchoredPanel open={open} anchor={trigger} onClose={(restore) => close(restore)} label={t('{{label}}を選択', { label: labelText })} className="model-picker-panel" onKeyDown={keys}>
      <div className="model-picker-search"><input ref={search} aria-label={t('モデルを検索')} placeholder={t('すべてのモデルを検索…')} value={query} onChange={e => setQuery(e.target.value)} /></div>
      {tags.length > 0 && <div className="model-picker-tags" aria-label={t('モデルの絞り込み')}>{tags.map(t => <button type="button" key={t} aria-pressed={tag === t} onClick={() => setTag(tag === t ? null : t)}>{t}</button>)}</div>}
      <div className="model-picker-results">{recent.length > 0 && <section aria-label={t('最近使用')}><h4>{t('最近使用')}</h4>{recent.map(m => row(m, 'recent'))}</section>}<section aria-label={t('モデル一覧')}><h4>{t('生成')}</h4>{filtered.map(m => row(m, 'all'))}{filtered.length === 0 && <p className="model-picker-empty" role="status">{t("該当するモデルはありません。")}</p>}</section></div>
    </AnchoredPanel>
  </>;
}
