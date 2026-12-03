import type { DirectorShotPlan } from './director-shot-plan.js';
import type { ProductBrief } from './original-plan.js';

/** Planning contracts only; no runtime validation or provider execution is implied. */
export interface ProductionDocumentRef { id: string; revision: number }
export interface ProductionDocument extends ProductionDocumentRef { version: 1 }
/** Seconds; start inclusive, end exclusive. The containing field defines the clock. */
export interface ProductionTimeRange { startSeconds: number; endSeconds: number }

export interface ProductionReferenceAsset {
  assetId: string;
  sha256: string;
  role: 'product' | 'environment' | 'character' | 'wardrobe' | 'keyframe' | 'voice' | 'music';
  origin: 'user-upload' | 'generated' | 'licensed';
  approval: 'pending' | 'approved' | 'rejected';
}

export interface ProductionEnvironment {
  id: string;
  name: string;
  description: string;
  layout: string;
  background: string;
  palette: string[];
  materials: string[];
  props: { id: string; description: string; position: string; mustRemainConsistent: boolean }[];
  lightSources: {
    id: string;
    kind: 'daylight' | 'practical' | 'studio';
    position: string;
    direction: string;
    softness: 'soft' | 'hard';
    intensityDescription: string;
    colorTemperatureKelvin?: number;
  }[];
  referenceAssetIds: string[];
  invariants: string[];
  allowedChanges: string[];
}

export interface ProductionCharacter {
  id: string;
  role: string;
  identityDescription: string;
  appearance: string;
  hairAndMakeup: string;
  wardrobe: string;
  accessories: string[];
  performanceStyle: string;
  referenceAssetIds: string[];
  invariants: string[];
  allowedChanges: string[];
}

/** Shared creative and identity rules for one complete film variant. */
export interface CreativeBible extends ProductionDocument {
  title: string;
  creativeConcept: string;
  audience: string;
  platform: string;
  language: string;
  narrativeObjective: string;
  product: {
    briefSnapshot: ProductBrief;
    identityInvariants: string[];
    allowedPresentationChanges: string[];
    /** One-based indices into briefSnapshot.facts, matching existing factIds. */
    requiredFactIds: number[];
  };
  globalVisualAnchor: string;
  environments: ProductionEnvironment[];
  characters: ProductionCharacter[];
  referenceAssets: ProductionReferenceAsset[];
  visualStyle: {
    aspectRatio: string;
    realism: string;
    colorTreatment: string;
    framingStyle: string;
    cameraMovementStyle: string;
    editingRhythm: string;
  };
  creativeAtmosphere: string[];
  prohibitedVisuals: string[];
  prohibitedClaims: string[];
}

/** An editorial beat is independent of provider request boundaries. */
export interface StoryBeat {
  id: string;
  order: number;
  /** Absolute range on the final film timeline. */
  range: ProductionTimeRange;
  purpose: 'hook' | 'context' | 'demonstration' | 'evidence' | 'payoff' | 'call-to-action';
  narrativeIntent: string;
  environmentId: string;
  characterIds: string[];
  visual: string;
  action: string;
  interaction?: { actorCharacterId: string; target: string; action: string; visibleResult: string };
  camera: DirectorShotPlan['cameraPlan'];
  openingState: string;
  endingState: string;
  factIds: number[];
  narrationCueIds: string[];
  captionCueIds: string[];
}

export interface StoryTimeline extends ProductionDocument {
  creativeBible: ProductionDocumentRef;
  durationSeconds: number;
  framesPerSecond: number;
  beats: StoryBeat[];
  sellingPointCoverage: {
    factId: number;
    required: boolean;
    beatIds: string[];
    demonstrationAction: string;
    expectedVisibleEvidence: string;
    narrationCueIds: string[];
  }[];
  pacing: {
    targetChangeIntervalSeconds: { min: number; max: number };
    allowedChangeKinds: ('action' | 'framing' | 'focus' | 'scene')[];
    exceptions: { beatId: string; reason: string }[];
  };
}

/** Model-authored decisions only; the server owns snapshots, references and defaults. */
export type ContinuityStateDraft = Partial<Omit<ContinuityState, 'product' | 'characters'>> & {
  product?: Partial<ContinuityState['product']>;
  characters?: (Pick<ContinuityState['characters'][number], 'characterId'> & Partial<ContinuityState['characters'][number]>)[];
};
export interface OriginalProductionDraft {
  creativeBible: Pick<CreativeBible, 'globalVisualAnchor'> & {
    environments: (Pick<ProductionEnvironment, 'id' | 'layout'> & {
      lightSources: Pick<ProductionEnvironment['lightSources'][number], 'kind' | 'position' | 'direction'>[];
    } & Partial<Omit<ProductionEnvironment, 'id' | 'layout' | 'lightSources'>>)[];
    characters: (Pick<ProductionCharacter, 'id' | 'identityDescription' | 'wardrobe'> & Partial<ProductionCharacter>)[];
  } & Partial<Omit<CreativeBible, 'globalVisualAnchor' | 'environments' | 'characters'>>;
  storyTimeline: {
    beats: (Pick<StoryBeat, 'id' | 'range' | 'environmentId' | 'characterIds' | 'visual' | 'action' | 'openingState' | 'endingState' | 'factIds'> & {
      camera: Pick<StoryBeat['camera'], 'framing' | 'movement'> & Partial<StoryBeat['camera']>;
    } & Partial<Omit<StoryBeat, 'camera'>>)[];
    sellingPointCoverage: Pick<StoryTimeline['sellingPointCoverage'][number], 'factId' | 'beatIds' | 'demonstrationAction' | 'expectedVisibleEvidence'>[];
  };
  continuityContracts: {
    outgoingState?: ContinuityStateDraft;
    incomingState?: ContinuityStateDraft;
    motivation?: string;
  }[];
}

export type ProductionControl = 'single-image' | 'multiple-images' | 'first-frame' | 'last-frame'
  | 'reference-video' | 'reference-voice' | 'speaker-id' | 'native-audio';

export interface ProductionClipBeat {
  storyBeatId: string;
  /** Local range within the generated clip, before any approved trim. */
  sourceRange: ProductionTimeRange;
  /** Absolute placement on the final film timeline. */
  timelineRange: ProductionTimeRange;
  action: string;
  camera: DirectorShotPlan['cameraPlan'];
}

/** One provider generation request; it may contain multiple editorial beats. */
export interface GenerationClip extends ProductionDocument {
  creativeBible: ProductionDocumentRef;
  storyTimeline: ProductionDocumentRef;
  audioMasterPlan: ProductionDocumentRef;
  order: number;
  environmentId: string;
  characterIds: string[];
  continuityGroupId: string;
  requestedDurationSeconds: number;
  beats: ProductionClipBeat[];
  provider: {
    providerId: string;
    model: string;
    configurationFingerprint: string;
    allowedDurationSeconds: number[];
    /** Tested capabilities only, not desired prompt instructions. */
    verifiedControls: ProductionControl[];
    capabilityEvidenceId: string;
  };
  references: {
    assetId: string;
    role: ProductionReferenceAsset['role'];
    control: ProductionControl;
    required: boolean;
  }[];
  /** Resolve only after the predecessor output passes validation. */
  predecessorReference?: { clip: ProductionDocumentRef; frame: 'last'; requiresValidatedOutput: true };
  unsupportedControlPolicy: 'block' | 'require-plan-revision';
  openingState: string;
  endingState: string;
  prompt: { scene: string; action: string; camera: string; restrictions: string[] };
  audioMode: 'silent' | 'native';
  narrationCueIds: string[];
  incomingContinuityContractId?: string;
  outgoingContinuityContractId?: string;
  postProduction: {
    /** Local source range, not final timeline time. */
    trim?: ProductionTimeRange;
    trimReason?: string;
    allowSpeedChange: false;
    allowFreezeFramePadding: false;
  };
}

export interface ContinuityState {
  environmentId: string;
  product: { appearance: string; position: string; orientation: string; usageState: string };
  characters: { characterId: string; wardrobe: string; pose: string; heldProps: string[] }[];
  propStates: { propId: string; state: string; position: string }[];
  framing: DirectorShotPlan['cameraPlan']['framing'];
  screenDirection: 'left-to-right' | 'right-to-left' | 'toward-camera' | 'away-from-camera' | 'stationary';
  lighting: string;
  actionPhase: string;
}

/** Planned boundary requirements, not a guarantee of model compliance. */
export interface ContinuityContract extends ProductionDocument {
  creativeBible: ProductionDocumentRef;
  storyTimeline: ProductionDocumentRef;
  fromClip: ProductionDocumentRef;
  toClip: ProductionDocumentRef;
  fromBeatId: string;
  toBeatId: string;
  boundaryTimeSeconds: number;
  relationship: 'continuous-action' | 'detail-cutaway' | 'scene-change';
  motivation: string;
  outgoingState: ContinuityState;
  incomingState: ContinuityState;
  mustMatch: ('product-identity' | 'environment' | 'character-identity' | 'wardrobe'
    | 'lighting' | 'props' | 'screen-direction' | 'action-state')[];
  allowedDifferences: { aspect: string; reason: string }[];
  referenceStrategy: 'shared-assets' | 'previous-tail-frame' | 'planned-keyframes';
  referenceAssetIds: string[];
  edit: {
    videoTransition: 'cut';
    cutOn: 'action' | 'composition' | 'speech-pause' | 'scene-boundary';
    audioBridge: 'continuous-master' | 'ambience-bridge' | 'independent';
    preserveWholeWords: true;
  };
  review: {
    beforeBoundarySeconds: number;
    afterBoundarySeconds: number;
    requiredChecks: ('product' | 'scene' | 'character' | 'action' | 'voice' | 'audio-seam')[];
    onUncertain: 'human-review' | 'block';
  };
  invalidationPolicy: 'changed-source-and-dependent-clips';
}

export interface NarrationCue {
  id: string;
  /** Planned absolute range; measured timings belong in a future alignment result. */
  range: ProductionTimeRange;
  beatIds: string[];
  text: string;
  factIds: number[];
  speakerId: string;
  delivery: { emotion: string; emphasis: string[]; pauseAfter: string[]; pace: string };
  requiresLipSync: boolean;
}

export type ProductionNarrationStrategy =
  | { mode: 'none' }
  | {
      mode: 'unified-voiceover';
      providerId: string;
      model: string;
      configurationFingerprint: string;
      synthesisScope: 'whole-film';
      alignment: 'forced-alignment' | 'asr-alignment';
      discardClipSpeech: true;
    }
  | {
      mode: 'native-lip-sync';
      providerId: string;
      model: string;
      configurationFingerprint: string;
      identityControl: 'speaker-id' | 'reference-voice' | 'prompt-only';
      continuityAssessment: 'unverified' | 'verified-for-configuration';
      keepWholeSentencesWithinClip: true;
      allowSilentVoiceReplacement: false;
    };

/** Full-film sound design; unified voiceover and native lip sync are explicit choices. */
export interface AudioMasterPlan extends ProductionDocument {
  creativeBible: ProductionDocumentRef;
  storyTimeline: ProductionDocumentRef;
  language: string;
  durationSeconds: number;
  sampleRateHz: number;
  channels: 1 | 2;
  narrationStrategy: ProductionNarrationStrategy;
  speakers: {
    id: string;
    role: 'narrator' | 'on-screen-character';
    characterId?: string;
    voiceDescription: string;
    providerVoiceId?: string;
    referenceVoiceAssetId?: string;
  }[];
  narrationCues: NarrationCue[];
  captions: {
    id: string;
    narrationCueId?: string;
    range: ProductionTimeRange;
    text: string;
    factIds: number[];
  }[];
  beds: {
    id: string;
    kind: 'music' | 'ambience';
    assetId: string;
    range: ProductionTimeRange;
    sourceOffsetSeconds: number;
    gainDb: number;
    loop: boolean;
    fadeInSeconds: number;
    fadeOutSeconds: number;
  }[];
  effects: {
    id: string;
    beatId: string;
    range: ProductionTimeRange;
    source: { kind: 'asset'; assetId: string } | { kind: 'native-clip'; clip: ProductionDocumentRef };
    description: string;
    gainDb: number;
  }[];
  mix: {
    targetIntegratedLufs: number;
    maxTruePeakDbtp: number;
    musicDuckingDb: number;
    ambienceDuckingDb: number;
    boundaryFadeMilliseconds: number;
  };
  restrictions: {
    allowExtraSpeech: false;
    allowSpeechTimeStretch: false;
    requireCompleteSentences: true;
    requireVoiceConsistencyReview: boolean;
  };
}

