import {
  aggregateContinuousSignals,
  BaselineProfile,
  BehavioralBiometricData,
  ContinuousRiskSignal,
  determineContinuousAction,
  DevicePostureData,
  evaluateBehavioralBiometrics,
  evaluateDevicePosture,
  evaluateNetworkContext,
  NetworkContextData,
  errorRateElevated,
  typingErrorRate,
} from './continuous-risk-signals.js';

const NOW = new Date('2026-01-15T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

function posture(
  overrides: Partial<DevicePostureData> = {},
): DevicePostureData {
  return {
    osVersion: '14.2',
    osBuild: '23C64',
    patchLevel: '2026-01-01',
    encryptedDisk: true,
    screenLockEnabled: true,
    antivirusActive: true,
    firewallActive: true,
    jailbreakRoot: false,
    customFirmware: false,
    MDMEnrolled: true,
    lastSecurityScan: null,
    complianceStatus: 'COMPLIANT',
    ...overrides,
  };
}

function network(
  overrides: Partial<NetworkContextData> = {},
): NetworkContextData {
  return {
    ipAddress: '203.0.113.10',
    isp: 'Example ISP',
    asn: 'AS64500',
    vpnDetected: false,
    proxyDetected: false,
    torExitNode: false,
    datacenter: false,
    asnReputation: 'NEUTRAL',
    country: 'DE',
    city: 'Berlin',
    latitude: 52.52,
    longitude: 13.405,
    ...overrides,
  };
}

const defaultNetworkPolicies = {
  allowVPNAcrossCountries: true,
  blockTorNodes: false,
  blockDatacenterIPs: false,
  allowedCountries: null as string[] | null,
  blockedASNs: null as string[] | null,
};

const baseline: BaselineProfile = {
  avgTypingSpeed: 200,
  avgMouseSpeed: 100,
  avgMouseVariance: 50,
  avgClickFrequency: 20,
  avgErrorRate: 0.05,
  avgSessionDuration: 30,
  avgIdleTime: 10,
  sampleCount: 10,
};

function behaviour(
  overrides: Partial<BehavioralBiometricData> = {},
): BehavioralBiometricData {
  return {
    typingSpeed: null,
    mouseMovementAvgSpeed: null,
    mouseMovementVariance: null,
    scrollSpeedAvg: null,
    clickFrequency: null,
    errorRateTyping: null,
    sessionDuration: null,
    idleTimeAvg: null,
    ...overrides,
  };
}

describe('continuous-risk-signals', () => {
  // ─── Device posture ────────────────────────────────────────────────────────
  describe('evaluateDevicePosture', () => {
    beforeEach(() => {
      jest.useFakeTimers({ now: NOW });
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    it('returns an untriggered zero-score signal for a fully compliant device', () => {
      expect(evaluateDevicePosture(posture())).toEqual({
        name: 'device_posture',
        score: 0,
        weight: 1,
        reason: 'Device posture is compliant',
        triggered: false,
      });
    });

    it('scores a jailbroken device 50 with weight 2.5', () => {
      expect(evaluateDevicePosture(posture({ jailbreakRoot: true }))).toEqual({
        name: 'device_posture',
        score: 50,
        weight: 2.5,
        reason: 'Device is jailbroken or has custom firmware',
        triggered: true,
      });
    });

    it('treats custom firmware the same as a jailbreak', () => {
      const s = evaluateDevicePosture(posture({ customFirmware: true }));
      expect(s.score).toBe(50);
      expect(s.weight).toBe(2.5);
    });

    it('gives the jailbreak verdict precedence over every other violation', () => {
      const s = evaluateDevicePosture(
        posture({
          jailbreakRoot: true,
          encryptedDisk: false,
          screenLockEnabled: false,
          antivirusActive: false,
          complianceStatus: 'NON_COMPLIANT',
        }),
        true,
      );
      expect(s.score).toBe(50);
    });

    it('scores missing disk encryption 25 when encryption is required (default)', () => {
      expect(evaluateDevicePosture(posture({ encryptedDisk: false }))).toEqual({
        name: 'device_posture',
        score: 25,
        weight: 2,
        reason: 'Disk encryption not enabled',
        triggered: true,
      });
    });

    it('reports encryption before screen lock when both are missing', () => {
      const s = evaluateDevicePosture(
        posture({ encryptedDisk: false, screenLockEnabled: false }),
      );
      expect(s.reason).toBe('Disk encryption not enabled');
      expect(s.score).toBe(25);
    });

    it('ignores missing encryption when the policy does not require it', () => {
      const s = evaluateDevicePosture(
        posture({ encryptedDisk: false }),
        false,
        {
          minDaysSinceScan: 7,
          requireEncryption: false,
          requireLockScreen: true,
        },
      );
      expect(s.triggered).toBe(false);
      expect(s.score).toBe(0);
    });

    it('scores a disabled screen lock 20 when required', () => {
      expect(
        evaluateDevicePosture(posture({ screenLockEnabled: false })),
      ).toEqual({
        name: 'device_posture',
        score: 20,
        weight: 2,
        reason: 'Screen lock not enabled',
        triggered: true,
      });
    });

    it('ignores a disabled screen lock when not required', () => {
      const s = evaluateDevicePosture(
        posture({ screenLockEnabled: false }),
        false,
        {
          minDaysSinceScan: 7,
          requireEncryption: true,
          requireLockScreen: false,
        },
      );
      expect(s.triggered).toBe(false);
    });

    it('does not require MDM by default', () => {
      const s = evaluateDevicePosture(posture({ MDMEnrolled: false }));
      expect(s.triggered).toBe(false);
    });

    it('scores a non-enrolled device 15 when MDM is required', () => {
      expect(
        evaluateDevicePosture(posture({ MDMEnrolled: false }), true),
      ).toEqual({
        name: 'device_posture',
        score: 15,
        weight: 1.5,
        reason: 'Device not enrolled in MDM',
        triggered: true,
      });
    });

    it('passes an enrolled device when MDM is required', () => {
      expect(evaluateDevicePosture(posture(), true).triggered).toBe(false);
    });

    it('does not flag a scan exactly minDaysSinceScan days old (strictly greater)', () => {
      const s = evaluateDevicePosture(
        posture({ lastSecurityScan: new Date(NOW.getTime() - 7 * DAY_MS) }),
      );
      expect(s.triggered).toBe(false);
    });

    it('flags a scan older than minDaysSinceScan with score 10 and the day count', () => {
      expect(
        evaluateDevicePosture(
          posture({ lastSecurityScan: new Date(NOW.getTime() - 8 * DAY_MS) }),
        ),
      ).toEqual({
        name: 'device_posture',
        score: 10,
        weight: 1,
        reason: 'Security scan outdated (8 days ago)',
        triggered: true,
      });
    });

    it('floors partial days when computing scan age', () => {
      const s = evaluateDevicePosture(
        posture({
          lastSecurityScan: new Date(NOW.getTime() - 7 * DAY_MS - DAY_MS / 2),
        }),
      );
      // 7.5 days → floor 7 → not > 7
      expect(s.triggered).toBe(false);
    });

    it('honours a custom minDaysSinceScan', () => {
      const s = evaluateDevicePosture(
        posture({ lastSecurityScan: new Date(NOW.getTime() - 2 * DAY_MS) }),
        false,
        {
          minDaysSinceScan: 1,
          requireEncryption: true,
          requireLockScreen: true,
        },
      );
      expect(s.reason).toBe('Security scan outdated (2 days ago)');
    });

    it('scores inactive antivirus 15', () => {
      expect(
        evaluateDevicePosture(posture({ antivirusActive: false })),
      ).toEqual({
        name: 'device_posture',
        score: 15,
        weight: 1.5,
        reason: 'Antivirus not active',
        triggered: true,
      });
    });

    it('scores inactive firewall 15 with a firewall reason', () => {
      const s = evaluateDevicePosture(posture({ firewallActive: false }));
      expect(s.score).toBe(15);
      expect(s.reason).toBe('Firewall not active');
    });

    it('names antivirus when both antivirus and firewall are inactive', () => {
      const s = evaluateDevicePosture(
        posture({ antivirusActive: false, firewallActive: false }),
      );
      expect(s.reason).toBe('Antivirus not active');
    });

    it('scores a NON_COMPLIANT status 20 when every individual check passes', () => {
      expect(
        evaluateDevicePosture(posture({ complianceStatus: 'NON_COMPLIANT' })),
      ).toEqual({
        name: 'device_posture',
        score: 20,
        weight: 2,
        reason: 'Device failed compliance check',
        triggered: true,
      });
    });

    it('treats UNKNOWN compliance as compliant', () => {
      expect(
        evaluateDevicePosture(posture({ complianceStatus: 'UNKNOWN' }))
          .triggered,
      ).toBe(false);
    });

    it('treats no reported posture as unknown: no score, no weight, not triggered', () => {
      expect(evaluateDevicePosture(null)).toEqual({
        name: 'device_posture',
        score: 0,
        weight: 0,
        reason: 'Device posture unknown: none reported',
        triggered: false,
        unknown: true,
      });
    });

    it('treats no reported posture as unknown even with every requirement on', () => {
      const s = evaluateDevicePosture(null, true, {
        minDaysSinceScan: 0,
        requireEncryption: true,
        requireLockScreen: true,
      });
      expect(s).toMatchObject({ score: 0, triggered: false, unknown: true });
    });

    it('still scores a reported posture that lacks disk encryption', () => {
      const s = evaluateDevicePosture(posture({ encryptedDisk: false }));
      expect(s).toMatchObject({ score: 25, triggered: true });
      expect(s.unknown).toBeUndefined();
    });
  });

  // ─── Network context ───────────────────────────────────────────────────────
  describe('evaluateNetworkContext', () => {
    it('returns an untriggered zero-score signal for a normal context', () => {
      expect(evaluateNetworkContext(network())).toEqual({
        name: 'network_context',
        score: 0,
        weight: 1,
        reason: 'Network context is normal',
        triggered: false,
      });
    });

    it('adds 30 for an ASN on the blocked list', () => {
      expect(
        evaluateNetworkContext(network(), {
          ...defaultNetworkPolicies,
          blockedASNs: ['AS64500'],
        }),
      ).toEqual({
        name: 'network_context',
        score: 30,
        weight: 1.5,
        reason: 'Blocked ASN detected',
        triggered: true,
      });
    });

    it('does not match blockedASNs when the context has no ASN or a different one', () => {
      const policies = { ...defaultNetworkPolicies, blockedASNs: ['AS1'] };
      expect(evaluateNetworkContext(network(), policies).score).toBe(0);
      expect(
        evaluateNetworkContext(network({ asn: null }), {
          ...defaultNetworkPolicies,
          blockedASNs: ['AS64500'],
        }).score,
      ).toBe(0);
    });

    it('adds 15 for a TOR exit node when TOR is not blocked', () => {
      const s = evaluateNetworkContext(network({ torExitNode: true }));
      expect(s.score).toBe(15);
      expect(s.reason).toBe('TOR exit node');
      expect(s.weight).toBe(1.5);
    });

    it('returns a fixed 50 for TOR when blocked by policy, discarding earlier points', () => {
      expect(
        evaluateNetworkContext(network({ torExitNode: true }), {
          ...defaultNetworkPolicies,
          blockTorNodes: true,
          blockedASNs: ['AS64500'],
        }),
      ).toEqual({
        name: 'network_context',
        score: 50,
        weight: 2,
        reason: 'TOR exit node detected (blocked by policy)',
        triggered: true,
      });
    });

    it('adds 10 for a datacenter IP when not blocked', () => {
      const s = evaluateNetworkContext(network({ datacenter: true }));
      expect(s.score).toBe(10);
      expect(s.reason).toBe('Datacenter IP');
    });

    it('returns a fixed 40 for a datacenter IP when blocked by policy', () => {
      expect(
        evaluateNetworkContext(network({ datacenter: true }), {
          ...defaultNetworkPolicies,
          blockDatacenterIPs: true,
        }),
      ).toEqual({
        name: 'network_context',
        score: 40,
        weight: 2,
        reason: 'Datacenter IP detected (blocked by policy)',
        triggered: true,
      });
    });

    it('ignores VPN when VPN across countries is allowed (default)', () => {
      expect(evaluateNetworkContext(network({ vpnDetected: true })).score).toBe(
        0,
      );
    });

    it('adds 15 for VPN when not allowed and a country is known', () => {
      const s = evaluateNetworkContext(network({ vpnDetected: true }), {
        ...defaultNetworkPolicies,
        allowVPNAcrossCountries: false,
      });
      expect(s.score).toBe(15);
      expect(s.reason).toBe('VPN detected in restricted context');
    });

    it('ignores VPN when not allowed but the country is unknown', () => {
      const s = evaluateNetworkContext(
        network({ vpnDetected: true, country: null }),
        { ...defaultNetworkPolicies, allowVPNAcrossCountries: false },
      );
      expect(s.score).toBe(0);
    });

    it('adds 10 for a proxy', () => {
      const s = evaluateNetworkContext(network({ proxyDetected: true }));
      expect(s.score).toBe(10);
      expect(s.reason).toBe('Proxy detected');
    });

    it.each([
      ['BLOCKED', 40, 'Blocked ASN reputation'],
      ['SUSPICIOUS', 20, 'Suspicious ASN reputation'],
    ] as const)(
      'scores ASN reputation %s as %i',
      (asnReputation, score, reason) => {
        const s = evaluateNetworkContext(network({ asnReputation }));
        expect(s.score).toBe(score);
        expect(s.reason).toBe(reason);
      },
    );

    it('does not score a TRUSTED ASN reputation', () => {
      expect(
        evaluateNetworkContext(network({ asnReputation: 'TRUSTED' })).score,
      ).toBe(0);
    });

    it('adds 20 for a country outside the allow-list', () => {
      const s = evaluateNetworkContext(network({ country: 'RU' }), {
        ...defaultNetworkPolicies,
        allowedCountries: ['DE', 'FR'],
      });
      expect(s.score).toBe(20);
      expect(s.reason).toBe('Country not allowed: RU');
    });

    it('does not score an allowed country or an unknown country', () => {
      const policies = {
        ...defaultNetworkPolicies,
        allowedCountries: ['DE'],
      };
      expect(evaluateNetworkContext(network(), policies).score).toBe(0);
      expect(
        evaluateNetworkContext(network({ country: null }), policies).score,
      ).toBe(0);
    });

    it('sums independent indicators, joins reasons in order, and caps at 100', () => {
      const s = evaluateNetworkContext(
        network({
          torExitNode: true,
          datacenter: true,
          vpnDetected: true,
          proxyDetected: true,
          asnReputation: 'BLOCKED',
          country: 'RU',
        }),
        {
          allowVPNAcrossCountries: false,
          blockTorNodes: false,
          blockDatacenterIPs: false,
          allowedCountries: ['DE'],
          blockedASNs: ['AS64500'],
        },
      );
      // 30 + 15 + 10 + 15 + 10 + 40 + 20 = 140 → capped
      expect(s.score).toBe(100);
      expect(s.triggered).toBe(true);
      expect(s.weight).toBe(1.5);
      expect(s.reason).toBe(
        [
          'Blocked ASN detected',
          'TOR exit node',
          'Datacenter IP',
          'VPN detected in restricted context',
          'Proxy detected',
          'Blocked ASN reputation',
          'Country not allowed: RU',
        ].join('; '),
      );
    });

    it('sums below the cap without clamping', () => {
      const s = evaluateNetworkContext(
        network({ proxyDetected: true, asnReputation: 'SUSPICIOUS' }),
      );
      expect(s.score).toBe(30);
      expect(s.reason).toBe('Proxy detected; Suspicious ASN reputation');
    });
  });

  // ─── Behavioral biometrics ─────────────────────────────────────────────────
  describe('evaluateBehavioralBiometrics', () => {
    it('refuses to score when the baseline has fewer than 5 samples', () => {
      expect(
        evaluateBehavioralBiometrics(behaviour({ typingSpeed: 2000 }), {
          ...baseline,
          sampleCount: 4,
        }),
      ).toEqual({
        name: 'behavioral_biometrics',
        score: 0,
        weight: 1,
        reason: 'Insufficient behavioral baseline data',
        triggered: false,
      });
    });

    it('scores once the baseline reaches exactly 5 samples', () => {
      const s = evaluateBehavioralBiometrics(behaviour({ typingSpeed: 400 }), {
        ...baseline,
        sampleCount: 5,
      });
      expect(s.triggered).toBe(true);
    });

    it('returns an untriggered signal when no current data is available', () => {
      expect(evaluateBehavioralBiometrics(behaviour(), baseline)).toEqual({
        name: 'behavioral_biometrics',
        score: 0,
        weight: 1,
        reason: 'Behavioral patterns match baseline',
        triggered: false,
      });
    });

    it('returns untriggered when all metrics match the baseline', () => {
      const s = evaluateBehavioralBiometrics(
        behaviour({
          typingSpeed: 200,
          mouseMovementAvgSpeed: 100,
          mouseMovementVariance: 50,
          clickFrequency: 20,
          errorRateTyping: 0.05,
          sessionDuration: 30,
          idleTimeAvg: 10,
        }),
        baseline,
      );
      expect(s.triggered).toBe(false);
      expect(s.score).toBe(0);
    });

    describe('typing speed', () => {
      it('does not flag a deviation exactly equal to the sensitivity', () => {
        // |340-200|/200 = 0.7, not > 0.7
        expect(
          evaluateBehavioralBiometrics(
            behaviour({ typingSpeed: 340 }),
            baseline,
          ).triggered,
        ).toBe(false);
      });

      it('scores deviation * 20 and reports the percentage', () => {
        expect(
          evaluateBehavioralBiometrics(
            behaviour({ typingSpeed: 400 }),
            baseline,
          ),
        ).toEqual({
          name: 'behavioral_biometrics',
          score: 20,
          weight: 1.25,
          reason: 'Typing speed deviation: 100% from baseline',
          triggered: true,
        });
      });

      it('rounds fractional scores', () => {
        // deviation 0.71 → 14.2 → 14
        expect(
          evaluateBehavioralBiometrics(
            behaviour({ typingSpeed: 342 }),
            baseline,
          ).score,
        ).toBe(14);
      });

      it('caps the typing contribution at 25', () => {
        // deviation 4 → 80 → capped to 25
        expect(
          evaluateBehavioralBiometrics(
            behaviour({ typingSpeed: 1000 }),
            baseline,
          ).score,
        ).toBe(25);
      });

      it('flags slower-than-baseline typing as well (absolute deviation)', () => {
        // |40-200|/200 = 0.8 → 16
        const s = evaluateBehavioralBiometrics(
          behaviour({ typingSpeed: 40 }),
          baseline,
        );
        expect(s.score).toBe(16);
        expect(s.reason).toBe('Typing speed deviation: 80% from baseline');
      });

      it('skips typing when the baseline average is zero', () => {
        expect(
          evaluateBehavioralBiometrics(behaviour({ typingSpeed: 1000 }), {
            ...baseline,
            avgTypingSpeed: 0,
          }).triggered,
        ).toBe(false);
      });

      it('respects a custom sensitivity', () => {
        // deviation 0.3 > 0.2 → 6
        const s = evaluateBehavioralBiometrics(
          behaviour({ typingSpeed: 260 }),
          baseline,
          0.2,
        );
        expect(s.score).toBe(6);
      });
    });

    it('scores mouse speed deviation * 15 and caps at 20', () => {
      const s = evaluateBehavioralBiometrics(
        behaviour({ mouseMovementAvgSpeed: 200 }),
        baseline,
      );
      expect(s.score).toBe(15);
      expect(s.reason).toBe('Mouse speed deviation: 100% from baseline');
      expect(
        evaluateBehavioralBiometrics(
          behaviour({ mouseMovementAvgSpeed: 300 }),
          baseline,
        ).score,
      ).toBe(20);
    });

    it('skips mouse speed when the baseline average is zero', () => {
      expect(
        evaluateBehavioralBiometrics(
          behaviour({ mouseMovementAvgSpeed: 900 }),
          {
            ...baseline,
            avgMouseSpeed: 0,
          },
        ).score,
      ).toBe(0);
    });

    it('adds a flat 15 for mouse variance anomalies', () => {
      const s = evaluateBehavioralBiometrics(
        behaviour({ mouseMovementVariance: 100 }),
        baseline,
      );
      expect(s.score).toBe(15);
      expect(s.reason).toBe('Mouse movement pattern variance anomaly');
    });

    it('adds a flat 10 for click frequency anomalies', () => {
      const s = evaluateBehavioralBiometrics(
        behaviour({ clickFrequency: 40 }),
        baseline,
      );
      expect(s.score).toBe(10);
      expect(s.reason).toBe('Click frequency deviation from baseline');
    });

    it('adds 20 when the typing error rate is more than double the baseline', () => {
      expect(
        evaluateBehavioralBiometrics(
          behaviour({ errorRateTyping: 0.11 }),
          baseline,
        ).score,
      ).toBe(20);
      // exactly double is not "more than"
      expect(
        evaluateBehavioralBiometrics(
          behaviour({ errorRateTyping: 0.1 }),
          baseline,
        ).score,
      ).toBe(0);
    });

    it('adds 15 for a session shorter than 20% of the baseline (strict)', () => {
      expect(
        evaluateBehavioralBiometrics(
          behaviour({ sessionDuration: 5 }),
          baseline,
        ),
      ).toMatchObject({
        score: 15,
        reason: 'Session duration unusually short',
      });
      expect(
        evaluateBehavioralBiometrics(
          behaviour({ sessionDuration: 6 }),
          baseline,
        ).score,
      ).toBe(0);
    });

    it('adds 10 for a session longer than 3x the baseline (strict)', () => {
      expect(
        evaluateBehavioralBiometrics(
          behaviour({ sessionDuration: 91 }),
          baseline,
        ),
      ).toMatchObject({ score: 10, reason: 'Session duration unusually long' });
      expect(
        evaluateBehavioralBiometrics(
          behaviour({ sessionDuration: 90 }),
          baseline,
        ).score,
      ).toBe(0);
    });

    it('uses 1.5x the sensitivity as the idle-time threshold', () => {
      // threshold 1.05: deviation 1.0 is not flagged, 1.1 is
      expect(
        evaluateBehavioralBiometrics(behaviour({ idleTimeAvg: 20 }), baseline)
          .score,
      ).toBe(0);
      expect(
        evaluateBehavioralBiometrics(behaviour({ idleTimeAvg: 21 }), baseline),
      ).toMatchObject({ score: 10, reason: 'Idle time pattern deviation' });
    });

    it('adds a 10-point bonus when three or more anomalies fire', () => {
      // 20 + 15 + 15 = 50, +10 bonus
      const s = evaluateBehavioralBiometrics(
        behaviour({
          typingSpeed: 400,
          mouseMovementAvgSpeed: 200,
          mouseMovementVariance: 100,
        }),
        baseline,
      );
      expect(s.score).toBe(60);
      expect(s.reason).toBe(
        'Typing speed deviation: 100% from baseline; Mouse speed deviation: 100% from baseline; Mouse movement pattern variance anomaly',
      );
    });

    it('does not add the bonus for exactly two anomalies', () => {
      const s = evaluateBehavioralBiometrics(
        behaviour({ typingSpeed: 400, mouseMovementAvgSpeed: 200 }),
        baseline,
      );
      expect(s.score).toBe(35);
    });

    it('lists at most three reasons and caps the total score at 100', () => {
      const s = evaluateBehavioralBiometrics(
        behaviour({
          typingSpeed: 1000, // 25
          mouseMovementAvgSpeed: 300, // 20
          mouseMovementVariance: 100, // 15
          clickFrequency: 40, // 10
          errorRateTyping: 0.5, // 20
          sessionDuration: 1, // 15
          idleTimeAvg: 100, // 10
        }),
        baseline,
      );
      // 115 + 10 bonus → capped
      expect(s.score).toBe(100);
      expect(s.reason.split('; ')).toHaveLength(3);
      expect(s.weight).toBe(1.25);
    });
  });

  // ─── Aggregation ───────────────────────────────────────────────────────────
  describe('aggregateContinuousSignals', () => {
    const sig = (score: number, weight: number): ContinuousRiskSignal => ({
      name: 's',
      score,
      weight,
      reason: '',
      triggered: score > 0,
    });

    it('returns 0 for no signals', () => {
      expect(aggregateContinuousSignals([])).toBe(0);
    });

    it('returns the score of a single signal regardless of weight', () => {
      expect(aggregateContinuousSignals([sig(42, 3)])).toBe(42);
    });

    it('computes the weighted average and rounds half up', () => {
      // (10*1 + 40*3) / 4 = 32.5 → 33
      expect(aggregateContinuousSignals([sig(10, 1), sig(40, 3)])).toBe(33);
    });

    it('dilutes a high score with zero-score signals', () => {
      // (50*2.5 + 0 + 0) / 4.5 = 27.78 → 28
      expect(
        aggregateContinuousSignals([sig(50, 2.5), sig(0, 1), sig(0, 1)]),
      ).toBe(28);
    });

    it('caps the aggregate at 100', () => {
      expect(aggregateContinuousSignals([sig(150, 1)])).toBe(100);
    });

    it('leaves an unknown device posture out of the average', () => {
      // (50*2.5 + 0) / 3.5 = 35.71 → 36, as without the posture signal
      expect(
        aggregateContinuousSignals([
          evaluateDevicePosture(null),
          sig(50, 2.5),
          sig(0, 1),
        ]),
      ).toBe(aggregateContinuousSignals([sig(50, 2.5), sig(0, 1)]));
    });

    it('returns 0 when every signal is unknown (weight 0)', () => {
      expect(aggregateContinuousSignals([evaluateDevicePosture(null)])).toBe(0);
    });
  });

  // ─── Action selection ──────────────────────────────────────────────────────
  describe('determineContinuousAction', () => {
    const thresholds = {
      alertThreshold: 30,
      stepUpThreshold: 50,
      blockThreshold: 80,
    };

    it.each([
      [0, 'MONITOR'],
      [29, 'MONITOR'],
      [30, 'ALERT'],
      [49, 'ALERT'],
      [50, 'STEP_UP'],
      [79, 'STEP_UP'],
      [80, 'TERMINATE'],
      [100, 'TERMINATE'],
    ] as const)('score %i → %s', (score, action) => {
      expect(determineContinuousAction(score, thresholds)).toBe(action);
    });

    it('checks the block threshold first when thresholds overlap', () => {
      expect(
        determineContinuousAction(40, {
          alertThreshold: 30,
          stepUpThreshold: 40,
          blockThreshold: 40,
        }),
      ).toBe('TERMINATE');
    });
  });
});

describe('typingErrorRate', () => {
  it('counts only samples that reported their errors', () => {
    expect(
      typingErrorRate([
        { burstLength: 10, errorCount: 1 },
        { burstLength: 10, errorCount: 0 },
        { burstLength: 50, errorCount: null }, // not reported: not counted
      ]),
    ).toBeCloseTo(0.05);
  });

  it('is unknown, not zero, when no sample reported errors', () => {
    expect(
      typingErrorRate([
        { burstLength: 10 },
        { burstLength: 10, errorCount: null },
      ]),
    ).toBeNull();
    expect(typingErrorRate([])).toBeNull();
    expect(typingErrorRate([{ burstLength: 0, errorCount: 1 }])).toBeNull();
  });
});

describe('errorRateElevated', () => {
  it.each([
    [0.1, 0.01, true], // 10x and 9 points above
    [0.05, 0.01, false], // 5x but only 4 points above
    [0.3, 0.2, false], // 10 points above but under double
    [0.41, 0.2, true],
    [0.06, 0, true], // a known zero: 6 points is enough
    [0.04, 0, false],
    [0.5, null, false], // unknown baseline
    [null, 0.01, false], // unknown current rate
  ])('current %p vs baseline %p -> %p', (current, baseline, want) => {
    expect(errorRateElevated(current, baseline)).toBe(want);
  });
});
