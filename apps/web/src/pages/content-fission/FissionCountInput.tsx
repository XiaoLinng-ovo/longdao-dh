import { useState } from 'react';

type Props = { value: number; onChange: (value: number) => void; disabled?: boolean; label?: string; testId?: string; max?: number };

export function FissionCountInput({ value, onChange, disabled, label = '裂变数量', testId, max }: Props) {
  const [draft, setDraft] = useState<{ value: number; text: string } | null>(null);
  const text = draft?.value === value ? draft.text : String(value);
  const invalid = !text.trim() || !Number.isSafeInteger(Number(text)) || Number(text) < 1 || (max !== undefined && Number(text) > max);
  return <input type="number" className="ui-input fission-count-input" min={1} max={max} step={1} inputMode="numeric"
    aria-label={label} aria-invalid={invalid || undefined} value={text} disabled={disabled} data-testid={testId}
    onChange={event => {
      const nextText = event.target.value;
      const next = Number(nextText);
      const valid = nextText.trim() !== '' && Number.isSafeInteger(next) && next >= 1 && (max === undefined || next <= max);
      setDraft({ value: valid ? next : value, text: nextText });
      if (valid && next !== value) onChange(next);
    }}
    onBlur={() => setDraft(null)}
    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />;
}
