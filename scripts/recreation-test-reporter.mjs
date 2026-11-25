// Node emits a structured aggregate summary after all test files finish.
export default async function* report(source) {
  for await (const event of source) {
    if (event.type === 'test:summary' && !event.data.file) {
      yield JSON.stringify(event.data) + '\n';
    }
  }
}
