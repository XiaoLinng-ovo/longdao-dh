export const campaignStatuses = ['draft', 'pending_review', 'approved', 'active', 'paused', 'completed', 'failed', 'rejected'] as const;
export type CampaignStatus = (typeof campaignStatuses)[number];

export type CampaignCommand = 'submit' | 'approve' | 'reject' | 'launch' | 'pause' | 'resume' | 'complete' | 'withdraw' | 'fail';

export type CampaignCommandSpec = {
  from: CampaignStatus[];
  to: CampaignStatus;
  event: string;
  audit: string;
  reasonRequired: boolean;
};

export const campaignCommands: Record<CampaignCommand, CampaignCommandSpec> = {
  submit: { from: ['draft', 'rejected'], to: 'pending_review', event: 'submitted', audit: 'campaign.submit', reasonRequired: false },
  approve: { from: ['pending_review'], to: 'approved', event: 'approved', audit: 'campaign.approve', reasonRequired: false },
  reject: { from: ['pending_review', 'approved'], to: 'rejected', event: 'rejected', audit: 'campaign.reject', reasonRequired: true },
  launch: { from: ['approved'], to: 'active', event: 'launched', audit: 'campaign.launch', reasonRequired: false },
  pause: { from: ['active'], to: 'paused', event: 'paused', audit: 'campaign.pause', reasonRequired: false },
  resume: { from: ['paused'], to: 'active', event: 'resumed', audit: 'campaign.resume', reasonRequired: false },
  complete: { from: ['active', 'paused'], to: 'completed', event: 'completed', audit: 'campaign.complete', reasonRequired: false },
  withdraw: { from: ['pending_review'], to: 'draft', event: 'withdrawn', audit: 'campaign.withdraw', reasonRequired: false },
  fail: { from: ['active'], to: 'failed', event: 'failed', audit: 'campaign.fail', reasonRequired: true },
};

export function campaignTransition(current: CampaignStatus, command: CampaignCommand): CampaignCommandSpec | null {
  const spec = campaignCommands[command];
  if (!spec) return null;
  if (current === spec.to) return spec;
  if (spec.from.includes(current)) return spec;
  return null;
}
