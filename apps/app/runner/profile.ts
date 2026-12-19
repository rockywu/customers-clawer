export type CustomerProfile = {
  version: 1;
  industry: string;
  description: string;
  minimum: number;
  clarity: number;
};
export type Fit = Pick<CustomerProfile, 'version' | 'minimum'> & {
  object: number;
  project: number;
  action: number;
  total: number;
  evidence: string;
};

export function checkFit(profile: CustomerProfile | undefined, fit: Fit | undefined, comment: string) {
  if (!profile && !fit) return;
  if (!profile || !fit || profile.version !== 1 || fit.version !== 1 ||
      !Number.isInteger(profile.minimum) || profile.minimum < 1 || profile.minimum > 100 ||
      fit.minimum !== profile.minimum || ![15,30].includes(fit.object) ||
      ![0,15,30].includes(fit.project) || ![0,15,30,40].includes(fit.action) ||
      fit.total !== fit.object + fit.project + fit.action || fit.total < profile.minimum ||
      typeof fit.evidence !== 'string' || !fit.evidence.trim() || Array.from(fit.evidence).length > 100 ||
      fit.evidence.includes('[已隐去]') || !comment.includes(fit.evidence)) throw Error('AI_INVALID');
}

export function redact(text: string) {
  return text.replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+|@[^\s，。]+|\d{7,}/gu, '[已隐去]').trim();
}

// The host adds only the frozen, confirmed profile. Signed JSON and v5
// scripts keep their existing calls and never choose the threshold.
export function analysisInput(input: object, profile?: CustomerProfile) {
  if (!profile) return input;
  return {...input, profile: {...profile, industry:redact(profile.industry), description:redact(profile.description)}};
}
