import { HttpError } from './http.js';

export type ReferenceVideoPolicy = { version: 1; protocol: 'dashscope-video-url-v1'; workspaceId: string;
  sourceConfigId: string; sourceRevision: number; bindingRevision: number; enterpriseRevision: number;
  revision: number; sampleFps: 2; proxyFps: 8; maxClipSeconds: 60; maxClipBytes: 8388608;
  compatibilitySha256: string; outboundAuthorizationSha256: string };
const uuid = (v: unknown) => typeof v === 'string' && v.length === 36 && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
export function validateReferenceVideoPolicy(value: unknown): ReferenceVideoPolicy {
  const v = value as ReferenceVideoPolicy;
  const keys = ['version','protocol','workspaceId','sourceConfigId','sourceRevision','bindingRevision','enterpriseRevision',
    'revision','sampleFps','proxyFps','maxClipSeconds','maxClipBytes','compatibilitySha256','outboundAuthorizationSha256'];
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length !== keys.length
    || !keys.every(key => Object.hasOwn(v,key)) || v.version !== 1 || v.protocol !== 'dashscope-video-url-v1'
    || !uuid(v.workspaceId) || !uuid(v.sourceConfigId)
    || ![v.sourceRevision,v.bindingRevision,v.enterpriseRevision,v.revision].every(n => Number.isSafeInteger(n) && n > 0)
    || v.sampleFps !== 2 || v.proxyFps !== 8 || v.maxClipSeconds !== 60 || v.maxClipBytes !== 8388608
    || ![v.compatibilitySha256,v.outboundAuthorizationSha256].every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)))
    throw new HttpError(409,'REFERENCE_VIDEO_POLICY_INVALID');
  return v;
}
