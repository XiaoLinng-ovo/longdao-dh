import { win32 } from 'node:path';

export function isManagedMinioProcess(process, binary, data) {
  const samePath = (left, right) => typeof left === 'string' && win32.resolve(left).toLowerCase() === win32.resolve(right).toLowerCase();
  const args = (process.CommandLine ?? '').match(/"[^"]*"|[^\s]+/g)?.map(value => value.replace(/^"|"$/g, '')) ?? [];
  return Number.isInteger(process.ProcessId) && process.ProcessId > 0
    && samePath(process.ExecutablePath, binary)
    && args[1] === 'server' && samePath(args[2], data)
    && args.includes('127.0.0.1:9000');
}
