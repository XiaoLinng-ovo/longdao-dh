import { query } from '../infrastructure/postgres.js';
import { defaultSpeechSettings } from '../infrastructure/ai-providers/speech.js';
import { aiCapabilities } from '../infrastructure/ai-providers/platform-config.js';
import { getWorkspaceSetting } from './settings/service.js';

type Connection = { id: string; name: string; baseUrl: string; model: string | null; hasApiKey: boolean };

export async function workspaceCapabilitySources(workspaceId: string) {
  const [connections, settings] = await Promise.all([
    query<Connection>(`SELECT id, name, base_url AS "baseUrl", model,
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
      let model = connection.model ?? '';
      let voice = defaultSpeechSettings.voice;
      if ((capability === 'transcription' || capability === 'speech') && connection.id === audio.configId) {
        model = capability === 'transcription'
          ? text(audio.transcriptionModel, defaultSpeechSettings.transcriptionModel)
          : text(audio.speechModel, defaultSpeechSettings.speechModel);
        voice = text(audio.voice, defaultSpeechSettings.voice);
      } else if (capability === 'video_generation' && connection.id === video.configId) {
        model = text(video.model, model);
      }
      return { ...connection, model, voice };
    });
    const usable = sources.filter(source => source.hasApiKey && source.baseUrl && source.model);
    const suggested = capability === 'transcription' || capability === 'speech'
      ? usable.find(source => source.id === audio.configId)
      : capability === 'video_generation'
        ? usable.find(source => source.id === video.configId)
        : usable.find(source => source.id !== audio.configId);
    return { capability, sources, suggestedSourceConfigId: suggested?.id };
  });
}
