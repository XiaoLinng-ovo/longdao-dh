import type { VideoMaterial } from '../features/workspace/types';
import records from '../../../../packages/contracts/data/buyin-hot-videos.json';

/** Shared canonical source catalogue; records remain links until ingested. */
export const buyinHotVideos: readonly VideoMaterial[] = records as VideoMaterial[];
