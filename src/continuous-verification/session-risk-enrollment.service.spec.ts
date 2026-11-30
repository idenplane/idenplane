import { SessionRiskEnrollment } from './session-risk-enrollment.service.js';

describe('SessionRiskEnrollment', () => {
  let prisma: { sessionRiskProfile: { create: jest.Mock } };
  let networkContext: { captureNetworkContext: jest.Mock };
  let enrollment: SessionRiskEnrollment;

  const enabled = { id: 'realm-1', adaptiveAuthEnabled: true };
  const session = {
    id: 'sess-1',
    userId: 'user-1',
    clientId: 'web-app',
    ipAddress: '203.0.113.5',
  };

  beforeEach(() => {
    prisma = {
      sessionRiskProfile: { create: jest.fn().mockResolvedValue({}) },
    };
    networkContext = {
      captureNetworkContext: jest.fn().mockResolvedValue({}),
    };
    enrollment = new SessionRiskEnrollment(
      prisma as any,
      networkContext as any,
    );
  });

  it('creates a profile the scheduler picks up at its next run', async () => {
    await enrollment.enroll(enabled, session);

    // No nextEvaluationAt: the scheduler treats a null one as due.
    expect(prisma.sessionRiskProfile.create).toHaveBeenCalledWith({
      data: {
        sessionId: 'sess-1',
        realmId: 'realm-1',
        userId: 'user-1',
        clientId: 'web-app',
      },
    });
  });

  it('captures the network context the scheduled evaluations reuse', async () => {
    await enrollment.enroll(enabled, session);

    expect(networkContext.captureNetworkContext).toHaveBeenCalledWith(
      'sess-1',
      'realm-1',
      'user-1',
      '203.0.113.5',
    );
  });

  it('does nothing in a realm without adaptive authentication', async () => {
    await enrollment.enroll(
      { id: 'realm-1', adaptiveAuthEnabled: false },
      session,
    );

    expect(prisma.sessionRiskProfile.create).not.toHaveBeenCalled();
    expect(networkContext.captureNetworkContext).not.toHaveBeenCalled();
  });

  it('skips the network capture of a session without an address', async () => {
    await enrollment.enroll(enabled, { ...session, ipAddress: null });

    expect(prisma.sessionRiskProfile.create).toHaveBeenCalled();
    expect(networkContext.captureNetworkContext).not.toHaveBeenCalled();
  });

  it('never throws: a failed profile write is logged and swallowed', async () => {
    prisma.sessionRiskProfile.create.mockRejectedValue(
      new Error('foreign key violation'),
    );

    await expect(enrollment.enroll(enabled, session)).resolves.toBeUndefined();
    expect(networkContext.captureNetworkContext).not.toHaveBeenCalled();
  });

  it('never throws: a failed network capture keeps the profile', async () => {
    networkContext.captureNetworkContext.mockRejectedValue('db down');

    await expect(enrollment.enroll(enabled, session)).resolves.toBeUndefined();
    expect(prisma.sessionRiskProfile.create).toHaveBeenCalled();
  });
});
