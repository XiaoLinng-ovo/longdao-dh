const normalizeNewlines = (value: string) => value.replace(/\r\n?/g, '\n');

export function scriptQuoteMatcher(value: unknown): (quote: string) => boolean {
  const texts: string[] = [];
  const collect = (item: unknown): void => {
    if (typeof item === 'string') texts.push(normalizeNewlines(item));
    else if (Array.isArray(item)) item.forEach(collect);
    else if (item && typeof item === 'object') Object.values(item).forEach(collect);
  };
  collect(value);
  // Match decoded field values separately: JSON escaping and field boundaries are not script text.
  return quote => Boolean(quote.trim()) && texts.some(text => text.includes(normalizeNewlines(quote)));
}
