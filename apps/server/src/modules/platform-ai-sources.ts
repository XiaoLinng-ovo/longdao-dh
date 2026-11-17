import { query } from '../infrastructure/postgres.js';
import { defaultSpeechSettings } from '../infrastructure/ai-providers/speech.js';
import { aiCapabilities, validAiBaseUrl } from '../infrastructure/ai-providers/platform-config.js';
import { getWorkspaceSetting } from './settings/service.js';

type Connection = { id: string; name: string; baseUrl: string; model: string | null; hasApiKey: boolean; revision: number; updatedAt: Date };

export async function workspaceCapabilitySources(workspaceId: string) {
  const [connections, settings] = await Promise.all([
    query<Connection>(`SELECT id, name, base_url AS "baseUrl", model, config_revision AS revision, updated_at AS "updatedAt",
      COALESCE(length(trim(api_key)) > 0, false) AS "hasApiKey"
      FROM ai_model_configs WHERE workspace_id=$1 AND enabled=true AND deleted_at IS NULL
      ORDER BY is_default DESC, updated_at DESC, created_at DESC`, [workspaceId]),
    getWorkspaceSetting(workspaceId, 'api-credentials'),
  ]);
  const audio = settings.providers.fission_audio?.publicConfig ?? {};
  const video = settings.providers.fission_video?.publicConfig ?? {};
  const text = (value: unknown, fallback: string) => typeof value === 'string' && value.trim() ? value.trim() : fallback;
  return aiCapabilities.map(capability => {
    const sources = (connections?.rows ?? []).map(connection => {
      let voice = defaultSpeechSettings.voice;
      if (capability === 'speech' && connection.id === audio.configId) {
        voice = text(audio.voice, defaultSpeechSettings.voice);
      }
      return { ...connection, model: connection.model?.trim() ?? '', voice, usable: connection.hasApiKey && Boolean(connection.model?.trim()) && validAiBaseUrl(connection.baseUrl) };
    });
    const usable = sources.filter(source => source.usable);
    const suggested = capability === 'transcription' || capability === 'speech'
      ? usable.find(source => source.id === audio.configId && source.model === (capability === 'speech'
        ? text(audio.speechModel, defaultSpeechSettings.speechModel) : text(audio.transcriptionModel, defaultSpeechSettings.transcriptionModel)))
      : capability === 'video_generation'
        ? usable.find(source => source.id === video.configId && source.model === text(video.model, ''))
        : undefined;
    return { capability, sources, suggestedSourceConfigId: suggested?.id };
  });
}
