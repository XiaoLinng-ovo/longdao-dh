import { createHash } from 'node:crypto';
import { skillVersion, type ProofreadInput, type ProofreadResult, type LearnedCorrection } from './index.js';

const record = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

export function proofreadBinding(input: ProofreadInput, model: string, configName: string, corrections: LearnedCorrection[],stable=false): string {
  const value={ skillVersion, workspaceId: input.workspaceId, model, configName,
    transcript: input.transcript, product: input.product, video: input.video, corrections,
    ...(input.subtitleObservations?{subtitleObservations:input.subtitleObservations}:{}),
    ...(input.acousticObservations?{acousticObservations:input.acousticObservations}:{}) };
  const canonical=(v:unknown):unknown=>Array.isArray(v)?v.map(canonical):record(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>[key,canonical(item)])):v;
  return createHash('sha256').update(JSON.stringify(stable?canonical(value):value)).digest('hex');
}

export function restoreProofreadCheckpoint(value: unknown, binding: string, input: ProofreadInput): ProofreadResult | null {
  if (!record(value) || value.binding !== binding || !record(value.result)) return null;
  const { transcript, report } = value.result;
  if (!record(transcript) || !Array.isArray(transcript.segments) || transcript.segments.length !== input.transcript.segments.length ||
      !record(report) || report.skill !== skillVersion || report.status !== 'completed' || !Array.isArray(report.issues) || !Array.isArray(report.corrections)) return null;
  if (transcript.segments.some((s, index) => !record(s) || typeof s.text !== 'string' || !s.text.trim() || s.text.length > 2000 ||
      s.start !== input.transcript.segments[index].start || s.end !== input.transcript.segments[index].end)) return null;
  if (transcript.text !== transcript.segments.map(s => (s as Record<string, unknown>).text).join(' ')) return null;
  return value.result as ProofreadResult;
}
