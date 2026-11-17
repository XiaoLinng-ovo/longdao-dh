import { apiBaseUrl } from './api-config';
import { fetchApiJson } from './api-json';

type Envelope<T> = { data: T; error?: { message?: string } | null };

export type SpeechSettings = { configId: string; transcriptionModel: string; speechModel: string; voice: string };
export type SpeechConfiguration = SpeechSettings & { connections: { id: string; name: string; baseUrl: string }[]; canEdit: boolean; platformManaged?: boolean; canTest?: boolean };
export type SpeechGatewayStatus = { ready: boolean; verified?: boolean; busy?: boolean; device?: string; message?: string; models: string[]; voices: { id: string; gender: string; language: string }[] };
export type SpeechTestResult = { sampleText: string; transcript: { text: string; segments: { start: number; end: number; text: string }[] }; durationSeconds: number; elapsedSeconds: number; audioBase64: string; mimeType: string };
export type TranscriptSegment = { start: number; end: number; text: string };
export type TranscriptProofread = {
  skill: string; checkedAt: string; status: 'completed' | 'partial'; model: string; warning?: string;
  corrections: { index: number; original: string; corrected: string; reason: string; basis: string }[];
  issues: { index: number; message: string }[];
  references: { status: 'verified' | 'not-configured' | 'unsupported' | 'failed' | 'no-evidence'; items: { title: string; url: string; summary: string }[] };
};
export type TranscriptReview = {
  analysisVersionId: string; revision: string | null; confirmed: boolean; reviewRequired: boolean; canEdit: boolean; duration: number;
  transcript: { model: string; text?: string; segments: TranscriptSegment[] };
  asrTranscript: { model: string; segments: TranscriptSegment[] } | null;
  asrError?: string; transcriptSource: string;
  proofread?: TranscriptProofread | null; proofreadRevision?: string | null;
};
export const fissionPipelineApi = {
  async proofread(taskId: string, input: { analysisVersionId: string; expectedProofreadRevision: string | null }): Promise<TranscriptReview> {
    const response = await fetch(`${apiBaseUrl.replace(/\/$/, '')}/api/v1/fission-pipeline/transcripts/${encodeURIComponent(taskId)}/proofread`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    });
    const result = await response.json();
    if (!response.ok || result.error) throw new Error(result.error?.message ?? '文字核查失败');
    return result.data;
  },
  async transcript(taskId: string, confirmation?: { analysisVersionId: string; expectedRevision: string | null; expectedProofreadRevision?: string | null; segments: TranscriptSegment[] }): Promise<TranscriptReview> {
    const { response, body: result } = await fetchApiJson<Envelope<TranscriptReview>>(`${apiBaseUrl.replace(/\/$/, '')}/api/v1/fission-pipeline/transcripts/${encodeURIComponent(taskId)}${confirmation ? '/confirm' : ''}`, {
      method: confirmation ? 'POST' : 'GET', credentials: 'include',
      ...(confirmation ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(confirmation) } : {}),
    });
    if (!response.ok || result.error) throw new Error(result.error?.message ?? '口播核查请求失败');
    return result.data;
  },
  async diagnostic<T>(action: 'speech-status' | 'speech-test', signal?: AbortSignal): Promise<T> {
    const response = await fetch((apiBaseUrl.endsWith('/') ? apiBaseUrl.slice(0, -1) : apiBaseUrl) + '/api/v1/fission-pipeline/' + action, { method: action === 'speech-test' ? 'POST' : 'GET', credentials: 'include', signal });
    const result = await response.json();
    if (!response.ok || result.error) throw new Error(result.error?.message ?? '语音网关连接失败');
    return result.data as T;
  },
  async request(method: 'GET' | 'PUT', body?: SpeechSettings, signal?: AbortSignal): Promise<SpeechConfiguration> {
    const response = await fetch(`${apiBaseUrl.replace(/\/$/, '')}/api/v1/fission-pipeline/config`, {
      method, credentials: 'include', signal,
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const result = await response.json();
    if (!response.ok || result.error) throw new Error(result.error?.message ?? '语音配置读取失败');
    return result.data;
  },
};

export type ProductBrief = { name: string; facts: string[]; appearance: string; prohibitedClaims: string; imageAssetIds: string[]; revision?: string; hasMainImage?: boolean };
export type VideoConfiguration = { configId: string; model: string; size: '720x1280' | '1280x720'; durationSeconds: number; allowedDurations?: number[]; canEditParameters?: boolean; connections: { id: string; name: string; model: string }[]; canEdit: boolean };
export const originalFissionApi = {
  async request<T>(path: string, method: 'GET' | 'PUT' | 'POST' = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
    const response = await fetch(`${apiBaseUrl.replace(/\/$/, '')}/api/v1/${path}`, {
      method, credentials: 'include', signal,
      ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const result = await response.json();
    if (!response.ok || result.error) throw new Error(result.error?.message ?? '原创视频资料请求失败');
    return result.data as T;
  },
  async uploadImage(file: File): Promise<string> {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024 || !file.size) throw new Error('请上传不超过 8MB 的 PNG、JPEG 或 WebP 商品图片');
    const { response, body } = await fetchApiJson<Envelope<{ id: string }>>(`${apiBaseUrl.replace(/\/$/, '')}/api/v1/assets/images`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': file.type }, body: file,
    });
    if (!response.ok || body.error) throw new Error(body.error?.message ?? (response.status === 413 ? '商品图片不能超过 8MB' : '商品图片上传失败，请重试'));
    return body.data.id;
  },
};
