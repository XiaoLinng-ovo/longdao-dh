import { useEffect, useState } from 'react';
import type { ResourceItem } from '../../services/resource-center-api';
import './resource-retention.css';

const day = 86400000;
export function resourceExpiry(item: Pick<ResourceItem, 'savedAt' | 'expiresAt'>) {
  return item.expiresAt ? Date.parse(item.expiresAt) : Date.parse(item.savedAt) + 15 * day;
}
export function remainingResourceDays(item: Pick<ResourceItem, 'savedAt' | 'expiresAt'>, now: number) {
  return Math.max(0, Math.ceil((resourceExpiry(item) - now) / day));
}
export function useResourceClock(deadline = Infinity) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 30000);
    const delay = deadline - Date.now();
    const expiryTimer = Number.isFinite(delay) && delay > 0 && delay < 2147483647 ? window.setTimeout(tick, delay) : undefined;
    return () => { window.clearInterval(timer); window.clearTimeout(expiryTimer); };
  }, [deadline]);
  return now;
}
export function ResourceRetention({item, now}: {item: Pick<ResourceItem, 'savedAt' | 'expiresAt'>; now: number}) {
  const days = remainingResourceDays(item, now);
  return <span className={'rc-retention' + (days <= 3 ? ' rc-retention-urgent' : '')}
    title={'到期时间：' + new Date(resourceExpiry(item)).toLocaleString('zh-CN', {hour12: false})}>
    {days > 0 ? `剩余 ${days} 天${days <= 3 ? '，请及时下载保存' : ''}` : '已到期'}
  </span>;
}
