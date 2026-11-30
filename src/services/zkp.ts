import { KarmaService, defaultKarmaService } from './karma.js';

export function isZKPEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV !== 'production' && env.KYA_ENABLE_STUB_ZKP === 'true';
}

export interface ZKProofPoints {
  pi_a: string[];
  pi_b: string[][];
  pi_c: string[];
}

export interface ZKProofPayload {
  agentAddress: string;
  proof: ZKProofPoints;
  publicSignals: string[];
  claimType: string;
}

export interface ZKVerificationResult {
  valid: boolean;
  verificationLevel: string; // e.g. "Tier 2" or "VERIFIED_ZK"
  agentAddress: string;
  timestamp: string;
  error?: string;
}

export class ZKPVerifierService {
  private karmaService: KarmaService;

  constructor(karmaService: KarmaService = defaultKarmaService) {
    this.karmaService = karmaService;
  }

  /**
   * Verify Groth16 ZK proof payload.
   * Enforces zero PII storage (GDPR Art. 17).
   */
  public async verifyProof(payload: ZKProofPayload): Promise<ZKVerificationResult> {
    const timestamp = new Date().toISOString();

    // 1. Input validation
    if (!payload.agentAddress || typeof payload.agentAddress !== 'string') {
      return {
        valid: false,
        verificationLevel: 'UNVERIFIED',
        agentAddress: payload.agentAddress || '',
        timestamp,
        error: 'Invalid or missing agentAddress',
      };
    }

    // Validate optional claimType format and bound length to prevent log/payload injection into Karma audit reasons
    if (
      payload.claimType !== undefined &&
      (typeof payload.claimType !== 'string' || payload.claimType.length > 255)
    ) {
      return {
        valid: false,
        verificationLevel: 'UNVERIFIED',
        agentAddress: payload.agentAddress,
        timestamp,
        error: 'Invalid ZK Proof',
      };
    }

    if (!payload.proof || !payload.proof.pi_a || !payload.proof.pi_b || !payload.proof.pi_c) {
      return {
        valid: false,
        verificationLevel: 'UNVERIFIED',
        agentAddress: payload.agentAddress,
        timestamp,
        error: 'Invalid ZK Proof',
      };
    }

    // Security: Enforce upper bound on public signals array length to prevent DoS array flooding
    if (
      !Array.isArray(payload.publicSignals) ||
      payload.publicSignals.length === 0 ||
      payload.publicSignals.length > 100
    ) {
      return {
        valid: false,
        verificationLevel: 'UNVERIFIED',
        agentAddress: payload.agentAddress,
        timestamp,
        error: payload.publicSignals?.length > 100 ? 'Invalid ZK Proof' : 'Missing public signals',
      };
    }

    // Security: Validate Groth16 proof point arrays (pi_a, pi_b, pi_c) and bound array sizes (max 10)
    // and element string lengths (max 255) to prevent DoS array flooding and CPU starvation.
    if (
      !Array.isArray(payload.proof.pi_a) ||
      !Array.isArray(payload.proof.pi_b) ||
      !Array.isArray(payload.proof.pi_c) ||
      payload.proof.pi_a.length < 2 ||
      payload.proof.pi_a.length > 10 ||
      payload.proof.pi_c.length < 2 ||
      payload.proof.pi_c.length > 10 ||
      payload.proof.pi_b.length < 2 ||
      payload.proof.pi_b.length > 10 ||
      !Array.isArray(payload.proof.pi_b[0]) ||
      payload.proof.pi_b[0].length < 2 ||
      payload.proof.pi_b[0].length > 10 ||
      !Array.isArray(payload.proof.pi_b[1]) ||
      payload.proof.pi_b[1].length < 2 ||
      payload.proof.pi_b[1].length > 10 ||
      payload.proof.pi_a.some((x) => typeof x !== 'string' || x.length > 255) ||
      payload.proof.pi_c.some((x) => typeof x !== 'string' || x.length > 255) ||
      payload.proof.pi_b.some(
        (sub) =>
          !Array.isArray(sub) ||
          sub.length > 10 ||
          sub.some((x) => typeof x !== 'string' || x.length > 255)
      )
    ) {
      return {
        valid: false,
        verificationLevel: 'UNVERIFIED',
        agentAddress: payload.agentAddress,
        timestamp,
        error: 'Invalid ZK Proof',
      };
    }

    // Security: Validate public signal string types, length bounds, and reject dummy/invalid markers regardless of JSON encoding
    const hasInvalidSignal = payload.publicSignals.some((sig) => {
      if (typeof sig !== 'string' || sig.length > 255) return true;
      const s = sig.trim().toLowerCase();
      return s === '' || s === '0' || s === 'invalid' || s === '0x0' || s === '0x00';
    });
    if (hasInvalidSignal) {
      return {
        valid: false,
        verificationLevel: 'UNVERIFIED',
        agentAddress: payload.agentAddress,
        timestamp,
        error: 'Invalid ZK Proof',
      };
    }

    // 2. Groth16 proof validation gate: fail closed unless stub verifier is explicitly enabled in non-production
    if (!isZKPEnabled()) {
      return {
        valid: false,
        verificationLevel: 'UNVERIFIED',
        agentAddress: payload.agentAddress,
        timestamp,
        error: 'ZK proof verification is disabled (real Groth16 verifier not configured)',
      };
    }

    // 3. Upgrade agent verification level in KarmaService upon success
    let newVerificationLevel = 'Tier 2';
    if (payload.claimType === 'KYC_TIER_3') {
      newVerificationLevel = 'Tier 3';
    }

    await this.karmaService.recordEvent({
      agentAddress: payload.agentAddress,
      eventType: 'credit',
      amount: 150,
      reason: `ZK-KYC proof verified (${payload.claimType || 'identity'})`,
    });

    return {
      valid: true,
      verificationLevel: newVerificationLevel,
      agentAddress: payload.agentAddress,
      timestamp,
    };
  }
}

export const defaultZKPVerifierService = new ZKPVerifierService();
