import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ZKPVerifierService, isZKPEnabled } from '../src/services/zkp.js';
import { KarmaService } from '../src/services/karma.js';
import { app } from '../src/app.js';
import { resetX402Receipts } from '../src/middleware/x402.js';

describe('Groth16 ZK-KYC Proof Verifier & REST Routes', () => {
  let karmaService: KarmaService;
  let zkpService: ZKPVerifierService;
  const origEnableStubZkp = process.env.KYA_ENABLE_STUB_ZKP;
  const origNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    karmaService = new KarmaService();
    karmaService.clearInMemory();
    zkpService = new ZKPVerifierService(karmaService);
    resetX402Receipts();
    process.env.KYA_ENABLE_STUB_ZKP = 'true';
  });

  afterEach(() => {
    if (origEnableStubZkp === undefined) {
      delete process.env.KYA_ENABLE_STUB_ZKP;
    } else {
      process.env.KYA_ENABLE_STUB_ZKP = origEnableStubZkp;
    }
    if (origNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = origNodeEnv;
    }
  });

  const validProofPayload = {
    agentAddress: 'ZK_AGENT_ADDRESS_1',
    proof: {
      pi_a: ['0x12345678', '0x87654321'],
      pi_b: [
        ['0x1111', '0x2222'],
        ['0x3333', '0x4444'],
      ],
      pi_c: ['0x5555', '0x6666'],
    },
    publicSignals: ['0x0001', '0x0002'],
    claimType: 'KYC_AGE_18',
  };

  describe('ZKPVerifierService Unit Tests', () => {
    it('should verify valid ZK proof payload and upgrade verification tier via KarmaService', async () => {
      const result = await zkpService.verifyProof(validProofPayload);

      expect(result.valid).toBe(true);
      expect(result.verificationLevel).toBe('Tier 2');
      expect(result.agentAddress).toBe('ZK_AGENT_ADDRESS_1');
      expect(result.timestamp).toBeDefined();

      // Check KarmaService updated agent score (100 base + 150 boost)
      const profile = await karmaService.getProfile('ZK_AGENT_ADDRESS_1');
      expect(profile.score).toBe(250);
      expect(profile.totalEvents).toBe(1);
    });

    it('should reject proof payload with missing public signals', async () => {
      const invalidPayload = {
        ...validProofPayload,
        publicSignals: [],
      };
      const result = await zkpService.verifyProof(invalidPayload);

      expect(result.valid).toBe(false);
      expect(result.error).toContain('Missing public signals');
    });

    it('should reject proof payload with corrupt/invalid proof points or signals', async () => {
      const corruptPayload = {
        ...validProofPayload,
        publicSignals: ['invalid'],
      };
      const result = await zkpService.verifyProof(corruptPayload);

      expect(result.valid).toBe(false);
      expect(result.error).toBe('Invalid ZK Proof');
    });

    it('should reject proof payload with malformed pi_b G2 structure', async () => {
      const malformedPiBPayload = {
        ...validProofPayload,
        proof: {
          ...validProofPayload.proof,
          pi_b: [['0x1111']] as any, // Only 1 element in inner array
        },
      };
      const result = await zkpService.verifyProof(malformedPiBPayload);

      expect(result.valid).toBe(false);
      expect(result.error).toBe('Invalid ZK Proof');
    });

    it('should reject proof payload with overlong claimType string exceeding limit', async () => {
      const overlongClaimPayload = {
        ...validProofPayload,
        claimType: 'A'.repeat(256),
      };
      const result = await zkpService.verifyProof(overlongClaimPayload);

      expect(result.valid).toBe(false);
      expect(result.error).toBe('Invalid ZK Proof');
    });

    it('should reject proof payload with numeric or type-confused invalid public signals', async () => {
      const numericSignalPayload = {
        ...validProofPayload,
        publicSignals: [0] as any,
      };
      const result = await zkpService.verifyProof(numericSignalPayload);

      expect(result.valid).toBe(false);
      expect(result.error).toBe('Invalid ZK Proof');

      const nonStringSignalPayload = {
        ...validProofPayload,
        publicSignals: [0x00] as any,
      };
      const result2 = await zkpService.verifyProof(nonStringSignalPayload);

      expect(result2.valid).toBe(false);
      expect(result2.error).toBe('Invalid ZK Proof');
    });

    it('should reject proof payload with non-string elements in pi_a, pi_b, or pi_c proof point arrays', async () => {
      const nonStringPiAPayload = {
        ...validProofPayload,
        proof: {
          ...validProofPayload.proof,
          pi_a: [12345, '0x87654321'] as any,
        },
      };
      const result1 = await zkpService.verifyProof(nonStringPiAPayload);
      expect(result1.valid).toBe(false);
      expect(result1.error).toBe('Invalid ZK Proof');

      const nonStringPiBPayload = {
        ...validProofPayload,
        proof: {
          ...validProofPayload.proof,
          pi_b: [
            ['0x1111', 2222],
            ['0x3333', '0x4444'],
          ] as any,
        },
      };
      const result2 = await zkpService.verifyProof(nonStringPiBPayload);
      expect(result2.valid).toBe(false);
      expect(result2.error).toBe('Invalid ZK Proof');

      const nonStringPiCPayload = {
        ...validProofPayload,
        proof: {
          ...validProofPayload.proof,
          pi_c: [{ obj: 'invalid' }, '0x6666'] as any,
        },
      };
      const result3 = await zkpService.verifyProof(nonStringPiCPayload);
      expect(result3.valid).toBe(false);
      expect(result3.error).toBe('Invalid ZK Proof');
    });

    it('should reject proof payload with publicSignals exceeding 100 elements or overlong signal elements', async () => {
      const oversizedSignalsPayload = {
        ...validProofPayload,
        publicSignals: new Array(101).fill('0x0001'),
      };
      const result1 = await zkpService.verifyProof(oversizedSignalsPayload);
      expect(result1.valid).toBe(false);
      expect(result1.error).toBe('Invalid ZK Proof');

      const overlongSignalElementPayload = {
        ...validProofPayload,
        publicSignals: ['0x0001', 'A'.repeat(256)],
      };
      const result2 = await zkpService.verifyProof(overlongSignalElementPayload);
      expect(result2.valid).toBe(false);
      expect(result2.error).toBe('Invalid ZK Proof');
    });

    it('should reject proof payload with proof point arrays exceeding 10 elements or overlong string elements', async () => {
      const oversizedPiAPayload = {
        ...validProofPayload,
        proof: {
          ...validProofPayload.proof,
          pi_a: new Array(11).fill('0x12345678'),
        },
      };
      const result1 = await zkpService.verifyProof(oversizedPiAPayload);
      expect(result1.valid).toBe(false);
      expect(result1.error).toBe('Invalid ZK Proof');

      const overlongPiAElementPayload = {
        ...validProofPayload,
        proof: {
          ...validProofPayload.proof,
          pi_a: ['0x12345678', 'B'.repeat(256)],
        },
      };
      const result2 = await zkpService.verifyProof(overlongPiAElementPayload);
      expect(result2.valid).toBe(false);
      expect(result2.error).toBe('Invalid ZK Proof');
    });
  });

  describe('REST Endpoint POST /api/v1/verify/zk-proof', () => {
    it('should return HTTP 402 Payment Required if X-Payment header is missing', async () => {
      const res = await app.request('/api/v1/verify/zk-proof', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(validProofPayload),
      });

      expect(res.status).toBe(402);
      const json = await res.json();
      expect(json.error).toBe('Payment Required');
    });

    it('should process valid ZK proof and return HTTP 200 with X-Payment header', async () => {
      const validAddress = 'KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E';
      const res = await app.request('/api/v1/verify/zk-proof', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_zk_proof_123',
        },
        body: JSON.stringify({
          ...validProofPayload,
          agentAddress: validAddress,
        }),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.result.valid).toBe(true);
      expect(json.result.verificationLevel).toBe('Tier 2');
    });

    it('should return HTTP 400 if agentAddress has invalid Algorand address format', async () => {
      const res = await app.request('/api/v1/verify/zk-proof', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_zk_proof_invalid_addr',
        },
        body: JSON.stringify({
          ...validProofPayload,
          agentAddress: 'INVALID_ADDRESS',
        }),
      });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toBe('Invalid Algorand address format');
    });

    it('should return HTTP 400 when invalid ZK proof is submitted', async () => {
      const validAddress = 'KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E';
      const res = await app.request('/api/v1/verify/zk-proof', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_zk_proof_invalid',
        },
        body: JSON.stringify({
          ...validProofPayload,
          agentAddress: validAddress,
          publicSignals: ['0x00'],
        }),
      });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toBe('Invalid ZK Proof');
    });

    it('should return HTTP 400 when non-string agentAddress is submitted', async () => {
      const res = await app.request('/api/v1/verify/zk-proof', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_zk_proof_non_string_addr',
        },
        body: JSON.stringify({
          ...validProofPayload,
          agentAddress: { bad: 'type' },
        }),
      });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toBe('agentAddress is required');
    });
  });

  describe('Phase 1 Fail-Closed ZKP Gate (#316)', () => {
    it('should report isZKPEnabled false by default and in production even if KYA_ENABLE_STUB_ZKP=true', () => {
      expect(isZKPEnabled({ NODE_ENV: 'test' } as NodeJS.ProcessEnv)).toBe(false);
      expect(isZKPEnabled({ NODE_ENV: 'development', KYA_ENABLE_STUB_ZKP: 'false' } as NodeJS.ProcessEnv)).toBe(false);
      expect(isZKPEnabled({ NODE_ENV: 'test', KYA_ENABLE_STUB_ZKP: 'true' } as NodeJS.ProcessEnv)).toBe(true);
      expect(isZKPEnabled({ NODE_ENV: 'production', KYA_ENABLE_STUB_ZKP: 'true' } as NodeJS.ProcessEnv)).toBe(false);
    });

    it('should fail closed in ZKPVerifierService.verifyProof without crediting karma when stub ZKP is disabled', async () => {
      delete process.env.KYA_ENABLE_STUB_ZKP;
      const result = await zkpService.verifyProof(validProofPayload);

      expect(result.valid).toBe(false);
      expect(result.verificationLevel).toBe('UNVERIFIED');
      expect(result.error).toContain('disabled');

      const profile = await karmaService.getProfile(validProofPayload.agentAddress);
      expect(profile.score).toBe(100);
      expect(profile.totalEvents).toBe(0);
    });

    it('should fail closed in ZKPVerifierService.verifyProof in production even when KYA_ENABLE_STUB_ZKP=true', async () => {
      process.env.NODE_ENV = 'production';
      process.env.KYA_ENABLE_STUB_ZKP = 'true';

      const result = await zkpService.verifyProof(validProofPayload);
      expect(result.valid).toBe(false);
      expect(result.verificationLevel).toBe('UNVERIFIED');

      const profile = await karmaService.getProfile(validProofPayload.agentAddress);
      expect(profile.score).toBe(100);
      expect(profile.totalEvents).toBe(0);
    });

    it('should return HTTP 501 on POST /api/v1/verify/zk-proof when ZKP is disabled', async () => {
      delete process.env.KYA_ENABLE_STUB_ZKP;
      const validAddress = 'KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E';

      const res = await app.request('/api/v1/verify/zk-proof', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_zk_disabled_501',
        },
        body: JSON.stringify({
          ...validProofPayload,
          agentAddress: validAddress,
        }),
      });

      expect(res.status).toBe(501);
      const json = await res.json();
      expect(json.success).toBe(false);
    });

    it('should return HTTP 501 on POST /api/v1/verify/zk-proof in production even if KYA_ENABLE_STUB_ZKP=true', async () => {
      process.env.NODE_ENV = 'production';
      process.env.KYA_ENABLE_STUB_ZKP = 'true';
      const validAddress = 'KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E';

      const res = await app.request('/api/v1/verify/zk-proof', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_zk_prod_501',
        },
        body: JSON.stringify({
          ...validProofPayload,
          agentAddress: validAddress,
        }),
      });

      expect(res.status).toBe(501);
    });
  });
});
