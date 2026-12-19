/**
 * Why a step stopped. Every code maps to one plain-language reason in Needs You.
 * needsYou: the user must act (sign in, fix a column mapping...). Otherwise the run failed outright.
 */
export type StepErrorCode =
  | 'signin_required'
  | 'portal_unreachable'
  | 'target_not_found'
  | 'origin_not_allowed'
  | 'report_invalid'
  | 'total_mismatch'
  | 'download_failed'
  | 'folder_not_allowed'
  | 'display_unverified'
  | 'cancelled'
  | 'internal';

export class StepError extends Error {
  code: StepErrorCode;
  needsYou: boolean;
  /** What the user can do next, in plain words. */
  action?: string;

  constructor(code: StepErrorCode, message: string, opts: { needsYou?: boolean; action?: string } = {}) {
    super(message);
    this.name = 'StepError';
    this.code = code;
    this.needsYou = opts.needsYou ?? true;
    this.action = opts.action;
  }
}
