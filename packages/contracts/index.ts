export type Role = 'brand_operator' | 'creator' | 'agency_operator' | 'platform_admin';
export type WorkflowStep = 'product' | 'video' | 'fission' | 'adflow' | 'analysis';
export type AsyncTaskStatus = 'idle' | 'running' | 'succeeded' | 'failed';

export interface WorkspaceContext { id: string; name: string; role: Role; }
export interface ProductRef { id: string; name: string; category: string; }
export interface VideoRef { id: string; title: string; productId: string; creatorName: string; }
export interface CampaignRef { id: string; productId: string; videoId: string; status: string; }
