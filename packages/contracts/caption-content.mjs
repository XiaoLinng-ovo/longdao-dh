// Interpret legacy caption instructions without changing the saved script.
const range = /^(\d+(?:\.\d+)?)\s*(?:秒|s)?\s*[-\u2013\u2014~\uFF5E至到]\s*(\d+(?:\.\d+)?)\s*(?:秒|s)\s*(?=[:\uFF1A]|两条均标|两行均标|两卡均标|均标)[:\uFF1A]?\s*/i;
const note = /^(?:(?:两条|两行|两卡|以上|全部|所有)?(?:均标|标注来源)|来源标签|资料来源|来源说明|制作备注|剪辑备注|字幕说明|用户提供的商品卖点\s*$)/;

export function parseCaptionContent(value) {
  const cues = [], notes = [];
  if (typeof value !== 'string') return { cues, notes };
  for (const original of value.split(/\r?\n/)) {
    let text = original.trim().replace(/^(?:花字\s*\/\s*字幕|花字|字幕)\s*[:\uFF1A]\s*/, '');
    if (!text) continue;
    const match = text.match(range);
    if (match) text = text.slice(match[0].length).trim();
    if (note.test(text)) { notes.push(original.trim()); continue; }
    // Numbered production lists are common in timed legacy captions, not plain copy.
    if (match) text = text.replace(/^\d+[.\u3001]\s+/, '');
    if (!text) continue;
    if (match && Number(match[2]) <= Number(match[1])) { notes.push(original.trim()); continue; }
    cues.push({ text, ...(match ? { startSeconds: Number(match[1]), endSeconds: Number(match[2]) } : {}) });
  }
  return { cues, notes };
}

export function resolveCaptionContent(value, duration, shotStart = 0) {
  const parsed = parseCaptionContent(value);
  const timed = parsed.cues.filter(cue => cue.startSeconds !== undefined);
  const fits = offset => timed.every(cue => cue.startSeconds >= offset && cue.endSeconds <= offset + duration);
  // Shot-relative is the convention; accept global times only when the entire set fits.
  const offset = fits(0) ? 0 : fits(shotStart) ? shotStart : null;
  return { notes: parsed.notes, cues: parsed.cues.flatMap(cue => {
    if (cue.startSeconds === undefined) return [{ text: cue.text, startSeconds: 0, endSeconds: duration }];
    if (offset === null) return [];
    return [{ text: cue.text, startSeconds: cue.startSeconds - offset, endSeconds: cue.endSeconds - offset }];
  }), unresolvedTiming: offset === null };
}
