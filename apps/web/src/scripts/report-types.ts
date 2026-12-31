import type { AllyFinding } from '@ally/core';
import type { ReportExtras } from './report-sections';

/** An audit as it is stored. Optional is what older ones do not have. */
export interface AuditResultJson extends ReportExtras {
  readonly target: { readonly url: string };
  readonly options?: {
    readonly recommendations?: boolean;
    readonly markupValidation?: boolean;
    readonly aiReview?: boolean;
  };
  readonly finishedAt: string;
  readonly score: { readonly value: number; readonly version?: number };
  readonly summary: { readonly uniqueFindings: number };
  readonly coverage: {
    readonly enginesSucceeded: number;
    readonly enginesConfigured: number;
    readonly keyboardAnalysis: string;
  };
  readonly engines?: readonly {
    readonly status: 'ok' | 'failed';
    readonly engine: { readonly id: string; readonly name: string };
    readonly findingCount?: number;
    readonly error?: { readonly message: string; readonly stack?: string };
  }[];
  readonly findings?: readonly AllyFinding[];
  readonly remediations?: Record<string, RemediationJson>;
  readonly aiReview?: AiReviewJson;
  readonly wcagReview?: {
    readonly standard: {
      readonly name: string;
      readonly version: string;
      readonly levels: readonly string[];
      readonly datasetRevision: string;
    };
    readonly criteria: readonly {
      readonly criterion: { readonly id: string; readonly title: string; readonly level: string };
      readonly statuses: readonly string[];
      readonly automatedFindingCount: number;
      readonly aiReviewCount: number;
      readonly manualReviewRequired: boolean;
    }[];
  };
}

export interface AiReviewJson {
  readonly enabled: boolean;
  readonly model?: string;
  readonly status: 'disabled' | 'pending' | 'completed' | 'partial' | 'failed' | 'unavailable';
  readonly reviews: readonly {
    readonly status: 'pending' | 'reviewed' | 'failed' | 'skipped';
    readonly task: {
      readonly id: string;
      readonly criterion: string;
      readonly rule: {
        readonly title: string;
        readonly level: string;
        readonly reviewGoal: string;
      };
      readonly evidenceRefs: readonly string[];
    };
    readonly result?: {
      readonly outcome: string;
      readonly confidence: string;
      readonly summary: string;
      readonly suggestedReview?: string;
    };
    readonly error?: string;
  }[];
}

export interface RemediationJson {
  readonly confidence: string;
  readonly summary: string;
  readonly why: string;
  readonly steps: readonly string[];
  readonly goodExample?: string;
  readonly badExample?: string;
  readonly references?: readonly {
    readonly label: string;
    readonly url: string;
  }[];
}
